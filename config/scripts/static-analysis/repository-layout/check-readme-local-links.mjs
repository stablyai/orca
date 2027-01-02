import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  isRatchetScript,
  RATCHET_SCRIPTS_DIR,
  ratchetName
} from '../ratchet-runner/ratchet-script-name.mjs'

// Docs-only CI skips some media owners; check index paths because GitHub cannot render uncommitted docs-site/feature-wall assets.
const TRANSLATED_README_DIR = path.join('docs', 'readme')
const RATCHET_GUIDE = 'config/scripts/static-analysis/README.md'
const CODE_GUIDES = [
  '.github/CONTRIBUTING.md',
  RATCHET_GUIDE,
  'docs/ARCHITECTURE.md',
  'docs/GLOSSARY.md',
  'mobile/README.md',
  'src/shared/settings/README.md'
]
// Directly in config/, where the checks keep their lists; product data lives elsewhere.
const RATCHET_LIST = /^config\/([^/]+)-(?:baseline\.txt|allowlist\.json)$/
const HIDDEN_MARKDOWN = /<!--[^]*?(?:-->|$)|```[^]*?```/g
const NAMED_LINK = /\[`([^`]+)`\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
const REPOSITORY_URL = /^https:\/\/github\.com\/stablyai\/orca\/(?:blob|tree)\/main\//
const EXTERNAL_TARGET = /^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i
const HTML_ATTRIBUTE = /\b(src|srcset|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
// CommonMark allows spaces and parentheses inside an angle-bracket destination.
const MARKDOWN_LINK = /!?\[[^\]]*\]\((?:<([^<>\n]*)>|([^)\s]+))(?:\s+"[^"]*")?\)/g
const MARKDOWN_CODE = /```[^]*?```|`[^`\n]+`/g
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

/** Every tracked file and the folders that hold them. */
function trackedPaths(root) {
  const stdout = execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
  const tracked = new Set()
  for (const file of stdout.split('\0').filter(Boolean)) {
    for (
      let entry = file;
      entry !== '.' && !tracked.has(entry);
      entry = path.posix.dirname(entry)
    ) {
      tracked.add(entry)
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

function* localTargets(markdown) {
  for (const [, attribute, doubleQuoted, singleQuoted] of markdown.matchAll(HTML_ATTRIBUTE)) {
    const value = doubleQuoted ?? singleQuoted
    // Only srcset lists candidates; each begins with its URL. src/href hold one whole URL.
    const targets = attribute.toLowerCase() === 'srcset' ? srcsetTargets(value) : [value.trim()]
    for (const target of targets) {
      if (target) {
        yield target
      }
    }
  }
  for (const [, angleDestination, bareDestination] of markdown.matchAll(MARKDOWN_LINK)) {
    yield angleDestination ?? bareDestination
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

function findBrokenPaths(root, tracked) {
  const broken = []
  for (const document of documentFiles(root)) {
    const markdown = readFileSync(path.join(root, document), 'utf8')
    for (const target of new Set(localTargets(markdown))) {
      if (EXTERNAL_TARGET.test(target) && !REPOSITORY_URL.test(target)) {
        continue
      }
      const resolved = resolveTarget(document, target)
      if (resolved === null || !tracked.has(resolved)) {
        broken.push({ document, target, resolved })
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

/** The name the ratchet guide must give a script or list; null for any other file. */
function guideName(file) {
  return file.startsWith(`${RATCHET_SCRIPTS_DIR}/`) && isRatchetScript(file)
    ? ratchetName(file)
    : (RATCHET_LIST.exec(file)?.[1] ?? null)
}

/** `name path` of every link in the guide's visible table rows. */
function ratchetRowLinks(guide) {
  const rows = guide.replace(HIDDEN_MARKDOWN, '').match(/^\|.*/gm) ?? []
  return new Set(
    [...rows.join('\n').matchAll(NAMED_LINK)].map(
      ([, name, target]) => `${name} ${resolveTarget(RATCHET_GUIDE, target)}`
    )
  )
}

/** Links no row of the ratchet guide has, labelled with the name `pnpm check:ratchets` takes. */
function findMissingRatchetLinks(root, tracked) {
  const linked = ratchetRowLinks(readFileSync(path.join(root, RATCHET_GUIDE), 'utf8'))
  return [...tracked].flatMap((file) => {
    const name = guideName(file)
    return name === null || linked.has(`${name} ${file}`)
      ? []
      : [`[\`${name}\`](${path.posix.relative(path.posix.dirname(RATCHET_GUIDE), file)})`]
  })
}

export function main(root = process.cwd()) {
  const tracked = trackedPaths(root)
  const missing = findMissingRatchetLinks(root, tracked)
  if (missing.length > 0) {
    console.error(`${RATCHET_GUIDE} must have a table row for each of these, linked like this:`)
    console.error(missing.map((link) => `- ${link}`).join('\n'))
  }
  const broken = findBrokenPaths(root, tracked)
  if (broken.length > 0) {
    console.error(`Docs path check failed with ${broken.length} broken path(s):`)
    for (const { document, target, resolved } of broken) {
      console.error(
        `- ${document}: ${target} -> ${resolved ?? 'outside the repository'} is not tracked`
      )
    }
  }
  if (missing.length + broken.length > 0) {
    return 1
  }
  console.log('Docs path check passed.')
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
