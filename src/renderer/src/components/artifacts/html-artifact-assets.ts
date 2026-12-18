import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import valueParser from 'postcss-value-parser'
import { artifactAssetMime } from '../../../../shared/artifacts/artifact-asset'
import {
  ARTIFACT_MAX_CONTENT_BYTES,
  artifactContentByteLength
} from '../../../../shared/artifacts/artifacts'
import { rewriteArtifactSrcset } from './artifact-srcset'
import { publicBaseTag, publicCssUrl } from './artifact-public-base'

type AssetReader = (path: string, maxBytes: number) => Promise<Uint8Array | null>
type Element = DefaultTreeAdapterTypes.Element
type Edit = { start: number; end: number; value: string }

function resolveAsset(ref: string, parent: string) {
  const [raw, ...fragment] = ref.split('#')
  const parts = parent.split('/').slice(0, -1)
  for (const segment of raw.split('?')[0].split('/')) {
    if (!segment || segment === '.') {
      continue
    }
    if (segment === '..') {
      if (!parts.pop()) {
        return null
      }
      continue
    }
    const name = decodeURIComponent(segment)
    if (name.includes('/')) {
      return null
    }
    parts.push(name)
  }
  const path = parts.join('/')
  const mime = artifactAssetMime(path)
  if (!mime) {
    return null
  }
  const hash = fragment.length
    ? `#${encodeURIComponent(decodeURIComponent(fragment.join('#')))
        .replaceAll("'", '%27')
        .replaceAll('(', '%28')
        .replaceAll(')', '%29')}`
    : ''
  return { path, mime, hash }
}

function dataUrl(bytes: Uint8Array, mime: string) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 16384) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 16384))
  }
  return `data:${mime};base64,${btoa(binary)}`
}

function local(ref: string) {
  return (
    !!ref && !ref.startsWith('#') && !ref.startsWith('//') && !/^(?!file:)[a-z][\w+.-]*:/i.test(ref)
  )
}

export async function bundleHtmlAssets(html: string, fileName: string, read: AssetReader) {
  const snapshots = new Map<string, Uint8Array>()
  const reviewed = await renderBundle(html, fileName, async (path, limit) => {
    const bytes = await read(path, limit)
    if (bytes) {
      snapshots.set(path, bytes)
    }
    return bytes
  })
  for (const path of snapshots.keys()) {
    if (!reviewed.included.has(path)) {
      snapshots.delete(path)
    }
  }
  async function applyBase(base: string): Promise<string> {
    const result = await renderBundle(
      html,
      fileName,
      async (path) => snapshots.get(path) ?? null,
      base
    )
    if (
      result.included.size !== snapshots.size ||
      [...result.omitted].some((ref) => !reviewed.omitted.has(ref))
    ) {
      throw new RangeError('The public URL leaves too little space for the reviewed assets.')
    }
    return result.content
  }
  return { ...reviewed, applyBase: reviewed.hasBase ? undefined : applyBase }
}

async function renderBundle(html: string, fileName: string, read: AssetReader, publicBase = '') {
  const included = new Set<string>()
  const omitted = new Set<string>()
  function skip(ref: string): void {
    omitted.add(ref.slice(0, 256).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '�'))
  }
  const edits: Edit[] = []
  let room = ARTIFACT_MAX_CONTENT_BYTES - artifactContentByteLength(html)
  let readBudget = room
  const cache = new Map<string, { url: string; paths: Set<string>; changed: boolean } | null>()
  const elements: Element[] = []
  const document = parse(html, { sourceCodeLocationInfo: true })
  const stack: DefaultTreeAdapterTypes.Node[] = [document]
  while (stack.length) {
    const node = stack.pop()
    if (!node) {
      break
    }
    if ('tagName' in node) {
      elements.push(node)
    }
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) {
        stack.push(node.childNodes[i])
      }
    }
  }
  const base = elements
    .find((e) => e.tagName === 'base' && e.attrs.some((a) => a.name === 'href'))
    ?.attrs.find((a) => a.name === 'href')?.value
  if (base !== undefined) {
    if (local(base)) {
      skip(`base href=${base}`)
    }
    return { content: html, included, omitted, hasBase: true }
  }

  if (publicBase) {
    const start =
      elements.find((el) => el.tagName === 'head')?.sourceCodeLocation?.startTag?.endOffset ??
      elements.find((el) => el.tagName === 'html')?.sourceCodeLocation?.startTag?.endOffset ??
      document.childNodes.find((node) => node.nodeName === '#documentType')?.sourceCodeLocation
        ?.endOffset ??
      0
    edits.push({ start, end: start, value: publicBaseTag(publicBase) })
  }

  async function asset(
    raw: string,
    parent = '',
    depth = 0,
    accepted = included,
    preserveBytes = false
  ): Promise<string> {
    const ref = raw.trim()
    if (!local(ref)) {
      return raw
    }
    try {
      const resolved =
        ref.length > 1024 || ref.startsWith('/') || depth > 6 ? null : resolveAsset(ref, parent)
      if (resolved) {
        const { path, mime, hash } = resolved
        let entry = cache.get(path)
        if (entry === undefined && cache.size < 256 && room > 128) {
          cache.set(path, null)
          const bytes = await read(path, Math.min(readBudget, Math.floor(((room - 64) * 3) / 4)))
          if (bytes) {
            readBudget -= bytes.length
            const paths = new Set([path])
            let changed = false
            let url: string
            if (mime === 'text/css') {
              const css = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
              // Nested data URLs are already counted in the encoded stylesheet.
              const before = room
              try {
                const rewritten = await rewriteCss(css, path, depth + 1, paths)
                changed = rewritten !== css
                url = dataUrl(changed ? new TextEncoder().encode(rewritten) : bytes, mime)
              } finally {
                room = before
              }
            } else {
              url = dataUrl(bytes, mime)
            }
            if (url.length <= room) {
              entry = { url, paths, changed }
              cache.set(path, entry)
            }
          }
        }
        if (entry && !(preserveBytes && entry.changed) && entry.url.length + hash.length <= room) {
          room -= entry.url.length + hash.length
          for (const dependency of entry.paths) {
            accepted.add(dependency)
          }
          return entry.url + hash
        }
      }
    } catch {
      // Invalid encoding, refused access and stale files stay out of the public copy.
    }
    skip(ref)
    return publicCssUrl(ref, parent, publicBase)
  }

  async function rewriteCss(css: string, parent = '', depth = 0, accepted = included) {
    const parsed = valueParser(css)
    const targets: valueParser.Node[] = []
    let importing = false
    parsed.walk((node) => {
      if (node.type === 'space' || node.type === 'comment') {
        return
      }
      if (node.type === 'function' && node.value.toLowerCase() === 'url') {
        const token = node.nodes[0]
        if (token && (token.type === 'string' || token.type === 'word')) {
          targets.push(token)
        }
      } else if (importing && node.type === 'string') {
        targets.push(node)
      }
      importing = node.type === 'word' && /(?:^|;)@import$/i.test(node.value)
    })
    for (const token of targets) {
      const value = await asset(token.value, parent, depth, accepted)
      if (publicBase && parent && value.startsWith('https:') && value !== token.value) {
        room -= value.length
        if (room < 0) {
          throw new RangeError('Stylesheet exceeds the artifact size limit.')
        }
      }
      token.value = value
    }
    return parsed.toString()
  }

  // Spend the budget on layout and images before optional films.
  const media: (() => Promise<void>)[] = []
  for (const el of elements) {
    const tag = el.tagName
    if (tag === 'style') {
      for (const child of el.childNodes) {
        const loc = child.sourceCodeLocation
        if ('value' in child && loc) {
          const value = await rewriteCss(child.value)
          if (value !== child.value) {
            edits.push({ start: loc.startOffset, end: loc.endOffset, value })
          }
        }
      }
    }
    for (const attr of el.attrs) {
      const { name, value } = attr
      const loc = el.sourceCodeLocation?.attrs?.[name]
      if (!loc || !value) {
        continue
      }
      let next = value
      if (name === 'style') {
        next = await rewriteCss(value)
      } else if (
        (name === 'src' &&
          ['img', 'script', 'audio', 'video', 'source', 'track', 'input'].includes(tag)) ||
        (name === 'poster' && tag === 'video') ||
        (name === 'href' &&
          tag === 'link' &&
          el.attrs.some(
            (a) => a.name === 'rel' && /\b(stylesheet|icon|preload|modulepreload)\b/i.test(a.value)
          )) ||
        (name === 'data-src' && /\.(?:webp|png|jpg|gif|mp4|webm|mp3)$/i.test(value))
      ) {
        if (/\.(mp4|mp3|webm|ogg|wav)(?:[?#]|$)/i.test(value)) {
          media.push(async () => {
            const url = await asset(value)
            if (url !== value) {
              edits.push({ start: loc.startOffset, end: loc.endOffset, value: `${name}="${url}"` })
            }
          })
          continue
        }
        const preserveBytes =
          tag === 'link' && el.attrs.some((a) => a.name === 'integrity' && a.value.trim())
        next = await asset(value, '', 0, included, preserveBytes)
      } else if (name === 'href' && tag === 'a' && local(value.trim())) {
        if (value.split('#')[0].replace(/^\.\//, '') === fileName) {
          next = value.includes('#') ? value.slice(value.indexOf('#')) : '#'
        } else {
          skip(value)
        }
      } else if (name === 'srcset' && (tag === 'img' || tag === 'source')) {
        next = await rewriteArtifactSrcset(value, asset)
      }
      if (next !== value) {
        edits.push({
          start: loc.startOffset,
          end: loc.endOffset,
          value: `${name}="${next.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"`
        })
      }
    }
  }
  for (const apply of media) {
    await apply()
  }
  const chunks: string[] = []
  let offset = 0
  for (const { start, end, value } of edits.sort((a, b) => a.start - b.start)) {
    if (start < offset) {
      continue
    }
    chunks.push(html.slice(offset, start), value)
    offset = end
  }
  chunks.push(html.slice(offset))
  return { content: chunks.join(''), included, omitted, hasBase: false }
}
