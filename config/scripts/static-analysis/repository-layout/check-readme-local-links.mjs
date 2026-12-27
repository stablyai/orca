import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

// Docs-only CI skips some media owners; check index paths because GitHub cannot render uncommitted docs-site/feature-wall assets.
const TRANSLATED_README_DIR = path.join('docs', 'readme')
const CODE_GUIDES = [
  '.github/CONTRIBUTING.md',
  'docs/ARCHITECTURE.md',
  'mobile/README.md',
  'src/shared/settings/README.md'
]
const REPOSITORY_URL = /^https:\/\/github\.com\/stablyai\/orca\/(?:blob|tree)\/main\//
const EXTERNAL_TARGET = /^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i
const HTML_TAG = /<[a-z](?:[^<>"']|"[^"]*"|'[^']*')*>/gi
const HTML_ATTRIBUTE = /\b(src|srcset|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
// CommonMark allows spaces and parentheses inside an angle-bracket destination.
const MARKDOWN_LINK = /(!?)\[[^[\]]*\]\((?:<([^<>\n]*)>|([^)\s]+))(?:\s+"[^"]*")?\)/g
// Fenced blocks, then inline code, which may wrap onto the next line but not past a blank one.
const MARKDOWN_CODE =
  /^(?:[ \t>]|[-*+] |\d+[.)] )*(`{3,}(?!.*`)|~{3,})[^]*?(?:^[ \t>]*\1[`~]*[ \t\r]*$|(?![^]))|(?<![\\`])(`+)(?!`)(?:(?!\n\s*\n)[^])*?(?<!`)\2(?!`)/gm
// Stops at the folder when the last segment holds a glob or placeholder.
const CODE_PATH =
  /(?<![\w./@-])(?:src|config|docs|mobile|native|cloud|tests|\.github)\/(?:[\w.@-]+\/)*(?:[\w.@-]+(?![\w.@-]*[*<{[]))?/g

function documentFiles(root) {
  const translated = readdirSync(path.join(root, TRANSLATED_README_DIR))
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => path.posix.join('docs', 'readme', name))
  return ['README.md', ...translated, ...CODE_GUIDES]
}

/** Every tracked file (true) and the folders that hold them (false). */
function trackedPaths(root) {
  const stdout = execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
  const tracked = new Map()
  for (const file of stdout.split('\0').filter(Boolean)) {
    for (
      let entry = file;
      entry !== '.' && !tracked.has(entry);
      entry = path.posix.dirname(entry)
    ) {
      tracked.set(entry, entry === file)
    }
  }
  return tracked
}

function* srcsetTargets(value) {
  let position = 0
  while (position < value.length) {
    while (position < value.length && /[\t\n\f\r ,]/.test(value[position])) {
      position++
    }
    if (position === value.length) {
      return
    }
    const start = position
    while (position < value.length && !/[\t\n\f\r ]/.test(value[position])) {
      position++
    }
    let end = position
    while (value[end - 1] === ',') {
      end--
    }
    // HTML URL tokens can contain commas; trailing commas end a URL-only candidate.
    yield value.slice(start, end)
    if (end < position) {
      continue
    }
    let inParentheses = false
    while (position < value.length) {
      const character = value[position++]
      if (character === '(') {
        inParentheses = true
      } else if (character === ')') {
        inParentheses = false
      } else if (character === ',' && !inParentheses) {
        break
      }
    }
  }
}

/** Each target, and whether it must be a file because it is shown as an image or video. */
function* localTargets(document) {
  const markdown = document.replace(MARKDOWN_CODE, ' ')
  const tags = (markdown.match(HTML_TAG) ?? []).join('\n')
  for (const [, attribute, doubleQuoted, singleQuoted] of tags.matchAll(HTML_ATTRIBUTE)) {
    const value = doubleQuoted ?? singleQuoted
    // Only srcset lists candidates; each begins with its URL. src/href hold one whole URL.
    const targets = attribute.toLowerCase() === 'srcset' ? srcsetTargets(value) : [value.trim()]
    for (const target of targets) {
      if (target) {
        yield { target, isMedia: attribute.toLowerCase() !== 'href' }
      }
    }
  }
  for (const [, bang, angleDestination, bareDestination] of markdown.matchAll(MARKDOWN_LINK)) {
    yield { target: angleDestination ?? bareDestination, isMedia: bang === '!' }
  }
}

// Decode only valid escape runs so a literal `%` in a file name stays as written.
function decodePercentEscapes(value) {
  return value.replace(/(?:%[0-9a-f]{2})+/gi, (escapes) => {
    try {
      return decodeURIComponent(escapes)
    } catch {
      return escapes
    }
  })
}

function resolveTarget(document, target) {
  const bare = target.split(/[?#]/)[0]
  if (!bare) {
    return null
  }
  const folder = REPOSITORY_URL.test(bare) ? '.' : path.posix.dirname(document)
  const resolved = path.posix
    .join(folder, decodePercentEscapes(bare.replace(REPOSITORY_URL, '')))
    .replace(/\/$/, '')
  return resolved.startsWith('../') ? null : resolved
}

/** Repo paths named in inline code or code blocks, such as `src/cli/specs/`. */
function codePaths(markdown) {
  return (markdown.match(MARKDOWN_CODE) ?? [])
    .flatMap((code) => code.match(CODE_PATH) ?? [])
    .map((name) => name.replace(/[./]+$/, ''))
}

function findBrokenPaths(root) {
  const tracked = trackedPaths(root)
  const broken = []
  for (const document of documentFiles(root)) {
    const markdown = readFileSync(path.join(root, document), 'utf8')
    const targets = new Map()
    for (const { target, isMedia } of localTargets(markdown)) {
      targets.set(target, isMedia || targets.get(target))
    }
    for (const [target, isMedia] of targets) {
      if (EXTERNAL_TARGET.test(target) && !REPOSITORY_URL.test(target)) {
        continue
      }
      const resolved = resolveTarget(document, target)
      if (resolved === null || !tracked.has(resolved)) {
        broken.push({ document, target, resolved })
      } else if (isMedia && !tracked.get(resolved)) {
        broken.push({ document, target, resolved, isFolder: true })
      }
    }
    for (const target of new Set(CODE_GUIDES.includes(document) ? codePaths(markdown) : [])) {
      // Nested guides name paths from their own folder as well as from the root.
      const nested = path.posix.join(path.posix.dirname(document), target)
      if (!tracked.has(target) && !tracked.has(nested)) {
        broken.push({ document, target, resolved: target })
      }
    }
  }
  return broken
}

export function main(root = process.cwd()) {
  const broken = findBrokenPaths(root)
  if (broken.length > 0) {
    console.error(`Docs path check failed with ${broken.length} broken path(s):`)
    for (const { document, target, resolved, isFolder } of broken) {
      console.error(
        `- ${document}: ${target} -> ${resolved ?? 'outside the repository'} is ${isFolder ? 'a folder, not a media file' : 'not tracked'}`
      )
    }
    return 1
  }
  console.log('Docs path check passed.')
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
