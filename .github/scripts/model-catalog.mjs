// Finds new models in the makers' public lists and prepares updates of Orca's model list.
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { build } from 'esbuild'
import { z } from 'zod'
import { isModelListDate } from '../../config/scripts/preflight/changed-checks/check-changed-code-quality.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const LIST = 'src/main/agent-cli-update/agent-cli-model-requirements'
// The app's own list reader and name rules, bundled so that plain Node can run them.
const appCode = `${await readFile(join(ROOT, `${LIST}.ts`), 'utf8')}
export { fetchList }
export { setMainHttpClient } from '../network/http-client'
export * from '../../shared/agent-session/options/model-catalog/legacy-agent-models'
export { compareAppVersions } from '../../shared/app-lifecycle/identity/app-version'
export { readFetchResponseBytesWithinLimit } from '../../shared/network/fetch-response-body'`
const { outputFiles } = await build({
  stdin: { contents: appCode, loader: 'ts', resolveDir: dirname(join(ROOT, LIST)) },
  absWorkingDir: ROOT,
  bundle: true,
  platform: 'node',
  format: 'esm',
  logLevel: 'silent',
  write: false,
  banner: {
    js: `import{createRequire}from'node:module';const require=createRequire(${JSON.stringify(join(ROOT, 'package.json'))});`
  }
})
const {
  claudeModelVersion,
  classifyAgentModels,
  compareAppVersions,
  fetchList,
  namesRelease,
  readFetchResponseBytesWithinLimit,
  setMainHttpClient
} = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`
)
// What apps released up to v1.4.324 accept: one row outside this and they refuse the whole list.
const RELEASED_LIST = z.object({
  models: z.array(
    z.object({
      agent: z.string(),
      id: z.string().min(1),
      name: z.string().min(1),
      minVersion: z.string().regex(/^\d+\.\d+\.\d+$/)
    })
  )
})

const MIB = 1024 * 1024
export const SOURCES = {
  anthropic: ['https://downloads.claude.ai/model-catalog/v1/catalog.json', 4 * MIB],
  openai: [
    'https://raw.githubusercontent.com/openai/codex/main/codex-rs/models-manager/models.json',
    4 * MIB
  ],
  modelsdev: ['https://models.dev/api.json', 16 * MIB]
}
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const VERSION = /^\d{1,4}(\.\d{1,5}){2}$/
const UNRELEASED = /preview|alpha|beta|experimental|latest|internal|test/i
const NEW = 'New models'
const KNOWN = 'Changes to known models'
const WITHHELD = [
  'preview',
  'alpha',
  'beta',
  'experimental',
  'internal',
  'hidden',
  'restricted',
  'disabled',
  'deprecated',
  'retired'
]
// The status words we know. Any other, null included, makes the row unreadable.
const STATUS = new Map([['released', true], ...WITHHELD.map((word) => [word, false])])

/** A reason that is safe to print: it never quotes what a source sent. */
class Refused extends Error {}
const need = (ok, reason) => {
  if (!ok) {
    throw new Refused(reason)
  }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
/** The one harmless use of a withheld word: prices of a released model's speed modes. */
const isSpeedModes = (word, value) =>
  word === 'experimental' &&
  isObject(value) &&
  same(Object.keys(value), ['modes']) &&
  isObject(value.modes) &&
  Object.entries(value.modes).every(
    ([mode, facts]) =>
      ['fast', 'flex', 'pro', 'ultrafast'].includes(mode) &&
      isObject(facts) &&
      Object.keys(facts).every((key) => key === 'cost' || key === 'provider')
  )
/** True, false, or undefined for a status we don't know. A withheld word counts unless plainly false. */
const isCurrent = (raw) =>
  STATUS.get('status' in raw ? raw.status : 'released') &&
  !WITHHELD.some((word) => word in raw && raw[word] !== false && !isSpeedModes(word, raw[word]))
const show = (value) =>
  value === null ? 'no minimum published' : [value ?? 'none'].flat().join(' ')
const sha = (text) => createHash('sha256').update(text).digest('hex')
/** One name per release, whatever the spelling; null when the id names no release. */
function releaseOf(agent, id) {
  if (agent === 'claude') {
    const own = claudeModelVersion(id)
    return own && `${own.family}-${own.version.join('.').replace(/\.0$/, '')}`
  }
  const name = id
    .toLowerCase()
    .replace(/-(\d{8}|\d{4}-\d\d-\d\d|\d{3})$/, '')
    .replace(/-(\d+)-(\d{1,2})(?=-|$)/, '-$1.$2')
    .replace(/\.0(?=-|$)/, '')
  return (agent === 'codex' ? /^gpt-\d/ : /^gemini-/).test(name) ? name : null
}

// How each maker's rows are found and read. `set` holds the fields that go into Orca's list.
const MAKERS = {
  anthropic: {
    agent: 'claude',
    source: 'anthropic',
    rows(doc, memory) {
      need(doc.schema_version === 1 && Number.isInteger(doc.version), 'changed form')
      need(doc.version >= memory.version, 'older than the version read before')
      need(Date.parse(doc.expires_at) > Date.now(), 'out of date')
      return doc.surfaces.cc.model_selector_config.find((entry) => entry.id === 'cc').models
    },
    read({ id, name, offered_on: on, section, runtime, thinking, ...row }) {
      const { family, effort_levels: levels } = runtime
      need(on === undefined || Array.isArray(on), 'unclear where it is offered')
      need(section === 'main' || section === 'overflow', 'unknown place')
      need(levels ? Array.isArray(levels) : thinking?.type !== 'effort', 'unclear efforts')
      need(family === (claudeModelVersion(id)?.family ?? family), 'family contradicts the id')
      const efforts = levels && EFFORTS.filter((level) => levels.includes(level))
      const set = { runsFrom: row.min_claude_code_version ?? null, family, section, efforts }
      return { name, offered: !on || on.includes('first_party'), set }
    }
  },
  openai: {
    agent: 'codex',
    source: 'openai',
    rows: (doc) => doc.models,
    read({ display_name: name, visibility, priority, upgrade, minimal_client_version: runsFrom }) {
      need(visibility === 'list' || visibility === 'hide', 'unknown visibility')
      need(Number.isInteger(priority), 'unreadable rank')
      need(upgrade === null || typeof upgrade?.model === 'string', 'unreadable successor')
      need(runsFrom, 'no minimum version')
      const rank = upgrade ? Infinity : priority
      return { name, offered: visibility === 'list', rank, set: { runsFrom } }
    }
  },
  google: {
    agent: 'google',
    source: 'modelsdev',
    rows: (doc) =>
      Object.entries(doc.google.models)
        .filter(([key]) => key.startsWith('gemini-'))
        .map(([key, row]) => ({ ...row, key })),
    read({ id, key, name, tool_call: tools }) {
      need(id === key, 'two different ids')
      need(typeof tools === 'boolean', 'unclear tool use')
      return { name, offered: tools, set: {} }
    }
  }
}

/** Every release a maker lists, once. An odd or contradictory row keeps only its number and a reason. */
function judge({ agent, read }, raws, newestKnown) {
  need(Array.isArray(raws) && raws.length > 0, 'changed form')
  const rows = raws.map((raw) => {
    const id = raw?.slug ?? raw?.id
    const release = typeof id === 'string' ? releaseOf(agent, id) : null
    try {
      const row = { ...read(raw), id, release }
      const min = row.set.runsFrom ?? newestKnown
      need(!min || VERSION.test(min), 'unreadable minimum version')
      const jumps = newestKnown && min.split('.')[0] !== newestKnown.split('.')[0]
      need(!jumps, 'implausible minimum version')
      const current = isCurrent(raw)
      need(current !== undefined, 'unknown status')
      row.offered &&= !UNRELEASED.test(`${id} ${row.name}`) && current
      if (row.offered) {
        need(release && /^[\w.-]{1,64}$/.test(id), 'not a release id')
        need(/^[A-Za-z][A-Za-z0-9 .-]{0,63}$/.test(row.name), 'unusual name')
        need(namesRelease(row.name, release), 'name contradicts the id')
      }
      return row
    } catch (error) {
      return { release, reason: error instanceof Refused ? error.message : 'unreadable' }
    }
  })
  const releases = new Map()
  for (const [release, twins] of Map.groupBy(rows, (row) => row.release)) {
    const facts = twins.map((row) => (row.reason ? '' : JSON.stringify([row.offered, row.set])))
    if (release && twins.length > 1 && (facts.includes('') || new Set(facts).size > 1)) {
      twins.forEach((row) => (row.reason ??= 'contradicts another row of the same release'))
    }
    // The undated spelling is the shortest; between word orders the family-first one sorts last.
    const order = (a, b) => a.id?.length - b.id?.length || (a.id < b.id ? 1 : -1)
    const row = twins.toSorted(order)[0]
    releases.set(release, row.reason ? {} : row)
  }
  releases.delete(null)
  const refused = rows.flatMap((row, i) => (row.reason ? [`row ${i + 1}: ${row.reason}`] : []))
  need(refused.length * 2 < rows.length, 'changed form')
  return { releases, refused }
}

/** The one list of changes: shown, remembered and applied from here. */
function changesFrom(maker, { releases, refused }, listed, alsoIn, seen = []) {
  const { agent } = MAKERS[maker]
  const known = new Map(listed.map((row) => [releaseOf(agent, row.id), row]))
  for (const before of [[...known.keys()], seen]) {
    const still = before.filter((release) => releases.get(release)?.id)
    need(before.length === 0 || still.length * 2 > before.length, 'half an answer')
  }
  const changes = []
  const change = (title, id, what, edit) =>
    changes.push({ title, key: `${id}: ${what}`, text: `${id}: ${what}`, id, ...edit })
  for (const [release, { id, ...ours }] of known) {
    const live = releases.get(release)
    if (live?.offered === false || (!live && refused.length === 0)) {
      change(KNOWN, id, 'hidden, restricted or gone from its maker; our row stays')
    }
    for (const [field, value] of live?.offered ? Object.entries(live.set) : []) {
      if (!same(value, ours[field])) {
        const what = `${field} ${show(ours[field])} -> ${show(value)}`
        change(KNOWN, id, what, { set: { [field]: value } })
      }
    }
  }
  const offered = [...releases.values()].filter((row) => row.offered)
  // A refused row may be one of the first five, so it keeps its place.
  const firstFive = offered
    .filter((row) => row.rank < Infinity)
    .toSorted((a, b) => a.rank - b.rank)
    .slice(0, Math.max(0, 5 - refused.length))
  for (const row of offered) {
    const { id, name, release, set } = row
    const old = classifyAgentModels(agent, [...listed, { id }]).legacy.has(id)
    if (known.has(release) || (set.section === 'overflow' && old)) {
      continue
    }
    const minimum = `${agent}${set.runsFrom ? ' from' : ':'} ${show(set.runsFrom)}`
    const own = agent === 'google' ? 'antigravity not known' : minimum
    const others = `opencode, omp, pi ${alsoIn[maker].has(release) ? 'yes' : 'not known'}`
    const text = `${name} (${id}): ${own}; ${others}`
    changes.push({ title: NEW, key: `new ${agent} ${release}`, text })
    if (agent === 'claude' || firstFive.includes(row)) {
      const added = { agent, id, name, minVersion: set.runsFrom ?? '0.0.0', ...set }
      const fields = Object.entries(added).map(([field, value]) => `${field} ${show(value)}`)
      const listedFrom = agent === 'claude' ? ', listedFrom not known' : ''
      change('Added to the picker list', id, fields.join(', ') + listedFrom, { row: added })
    }
  }
  return changes
}

const oneLine = (list) => list.replace(/\s+/g, ' ').replace('[ ', '[').replace(' ]', ']')
const format = (doc) => `${JSON.stringify(doc, null, 2).replace(/\[\s+"[^\]]*\]/g, oneLine)}\n`

/** The new list as text, once this checkout's reader and the released apps' rule accept it. */
async function buildList(baseText, changes, memory) {
  const doc = JSON.parse(baseText)
  const date = doc.updatedAt
  need(isModelListDate(date), 'it has no valid date')
  need(date >= memory.listDate, 'its date is older than the one published before')
  memory.listDate = date
  need(format(doc) === baseText, 'the list file is not in its usual form')
  for (const { id, set, row } of changes) {
    if (row) {
      const last = doc.models.findLastIndex((entry) => entry.agent === row.agent)
      doc.models.splice(last + 1 || doc.models.length, 0, row)
    }
    const target = doc.models.find((entry) => entry.id === id)
    Object.assign(target ?? {}, set)
  }
  if (format(doc) !== baseText) {
    // Apps keep the list with the newest date. The same change keeps its date, and so its batch id.
    const shown = memory.batches.find(
      ({ base, next }) => base === sha(baseText) && next !== baseText
    )
    const now = new Date(Math.max(Date.now(), Date.parse(date) + 1)).toISOString()
    doc.updatedAt = shown ? JSON.parse(shown.next).updatedAt : now
    need(isModelListDate(doc.updatedAt), 'its date is too far ahead')
  }
  const text = format(doc)
  if (text !== baseText) {
    setMainHttpClient({ fetch: async () => new Response(text) })
    const read = await fetchList().catch(() => null)
    const ours = JSON.parse(text).models.filter(
      ({ agent }) => agent === 'claude' || agent === 'codex'
    )
    const all = same(
      read?.models.map(({ id }) => id),
      ours.map(({ id }) => id)
    )
    need(
      all && RELEASED_LIST.safeParse(JSON.parse(text)).success,
      'our app cannot read the new list'
    )
  }
  return text
}

/** Missing or damaged: start again, quietly. Any other trouble with the file stops the run. */
async function readMemory(path) {
  const file = await readFile(path, 'utf8').catch((error) => {
    need(error.code === 'ENOENT', 'the memory file cannot be opened')
    return ''
  })
  const [seal, text] = file.split('\n')
  return text && seal === sha(text)
    ? JSON.parse(text)
    : { version: 0, listDate: '', seen: {}, keys: [], failing: {}, batches: [] }
}

async function replaceFile(path, text, mode) {
  const temporary = `${path}.${process.pid}.tmp`
  await writeFile(temporary, text, { mode })
  await rename(temporary, path)
}

async function check(baseText, memory, fetchFn) {
  const failed = new Map()
  const attempt = (key, work) =>
    Promise.resolve()
      .then(work)
      .catch((error) => {
        failed.set(key, error instanceof Refused ? error.message : 'could not be read')
      })
  const docs = {}
  const signal = AbortSignal.timeout(45_000)
  const read = async (source, [url, limit]) => {
    const response = await fetchFn(url, { credentials: 'omit', redirect: 'error', signal })
    if (response.status !== 200) {
      await response.body?.cancel()
      need(false, `answered ${response.status}`)
    }
    const bytes = await readFetchResponseBytesWithinLimit(response, limit)
    const doc = JSON.parse(Buffer.from(bytes).toString('utf8'))
    const parts = source === 'modelsdev' ? Object.keys(MAKERS).map((m) => doc?.[m]?.models) : [doc]
    need(parts.every(isObject), 'changed form')
    docs[source] = doc
  }
  await Promise.all(Object.entries(SOURCES).map(([key, at]) => attempt(key, () => read(key, at))))

  const alsoIn = {}
  const changes = []
  const reported = new Set(memory.keys)
  for (const [maker, rules] of Object.entries(MAKERS)) {
    const { agent, source, rows } = rules
    const usable = Object.entries(docs.modelsdev?.[maker].models ?? {}).filter(
      ([id, raw]) => raw?.id === id && raw.tool_call === true && isCurrent(raw)
    )
    alsoIn[maker] = new Set(usable.map(([id]) => releaseOf(agent, id)))
    const listed = JSON.parse(baseText).models.filter((row) => row.agent === agent)
    const newestKnown = listed
      .map((row) => row.minVersion)
      .toSorted(compareAppVersions)
      .at(-1)
    const compare = () => {
      const judged = judge(rules, rows(docs[source], memory), newestKnown)
      const found = changesFrom(maker, judged, listed, alsoIn, memory.seen[maker])
      const unseen = found.filter(({ title, key }) => title === NEW && !reported.has(key))
      // The first good read only remembers what is there.
      const first = !reported.has(`read ${maker}`)
      need(first || unseen.length <= 20, 'too many new models at once')
      changes.push(...found)
      if (first) {
        ;[`read ${maker}`, ...found.map(({ key }) => key)].forEach((key) => reported.add(key))
      }
      memory.seen[maker] = [...judged.releases.keys()]
      memory.version = maker === 'anthropic' ? docs.anthropic.version : memory.version
      if (judged.refused.length > 0) {
        failed.set(`${maker} rows`, judged.refused.slice(0, 10).join('; '))
      }
    }
    await (docs[source] && attempt(source, compare))
  }
  const next = (await attempt('list', () => buildList(baseText, changes, memory))) ?? baseText
  memory.failing = Object.fromEntries(
    [...failed].map(([key]) => [key, (memory.failing[key] ?? 0) + 1])
  )
  const usable = failed.has('list') ? [] : changes
  const trouble = [...failed].map(([key, why]) => ({
    title: key === 'list' ? 'Our own list needs a fix' : 'Failed three times in a row',
    key: `failed ${key}`,
    text: `${key}: ${why}`,
    lasting: key === 'list' || memory.failing[key] >= 3
  }))
  // A source that recovered is reported again if it fails again.
  for (const key of reported) {
    if (key.startsWith('failed ') && !failed.has(key.slice(7))) {
      reported.delete(key)
    }
  }
  memory.keys = [...reported]
  const due = [...usable, ...trouble.filter(({ lasting }) => lasting)]
  const fresh = due.filter(({ key }) => !reported.has(key))
  if (fresh.length === 0) {
    return null
  }
  const before = usable.filter(({ key, row, set }) => reported.has(key) && (row || set))
  const sections = Map.groupBy(fresh, ({ title }) => title)
  sections.set('Known before, still part of this batch', before)
  sections.set(
    'Not used this time, our rows stay',
    trouble.filter(({ key, lasting }) => !lasting || reported.has(key))
  )
  const text = [...sections]
    .filter(([, items]) => items.length > 0)
    .map(([title, items]) => [title, ...items.map((item) => `- ${item.text}`)].join('\n'))
    .concat(
      `The list file ${next === baseText ? 'stays as it is' : 'changes and gets a new date when this batch is written'}.`
    )
    .join('\n\n')
  const keys = [...fresh, ...before].map(({ key }) => key)
  const batch = { base: sha(baseText), next, text, keys }
  const id = sha(JSON.stringify(batch)).slice(0, 12)
  memory.batches = [...memory.batches.filter((old) => old.id !== id), { id, ...batch }].slice(-10)
  return `Batch ${id}\n\n${text}`
}

/**
 * check | ack <batch> | write <batch>, each with --state <memory file> and maybe --file <list>.
 * `check` remembers what it shows, `ack` marks it as reported, `write` puts exactly that in the file.
 */
export async function run(argv, { fetch: fetchFn = fetch, out = console.log } = {}) {
  const options = { state: { type: 'string' }, file: { type: 'string' } }
  const { positionals, values } = parseArgs({ args: argv, options, allowPositionals: true })
  const [command, id] = positionals
  const { state, file = join(ROOT, `${LIST}.json`) } = values
  need(state && ['check', 'ack', 'write'].includes(command), 'usage: see the comment above run')
  const memory = await readMemory(state)
  const batch = memory.batches.find((entry) => entry.id === id)
  need(command === 'check' || batch, 'no such batch; run check again')
  const stale = command === 'write' && sha(await readFile(file)) !== batch.base
  if (command === 'write' && !stale) {
    await replaceFile(file, batch.next, 0o644)
    out(batch.text)
    return 0
  }
  let report = null
  if (command === 'check') {
    report = await check(await readFile(file, 'utf8'), memory, fetchFn)
  } else {
    // A batch that is out of date is forgotten, so that the next check reports it afresh.
    const others = memory.keys.filter((key) => !batch.keys.includes(key))
    memory.keys = stale ? others : [...others, ...batch.keys]
  }
  await mkdir(dirname(state), { recursive: true, mode: 0o700 })
  const text = JSON.stringify(memory)
  await replaceFile(state, `${sha(text)}\n${text}`, 0o600)
  need(!stale, 'the list changed since this batch; run check again')
  if (report) {
    out(report)
  }
  return report || command === 'ack' ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Quiet exits 3, so that a crash (1) can't pass for "nothing new".
  process.exitCode = await run(process.argv.slice(2)).then(
    (code) => code && 3,
    (error) => {
      console.error(
        error instanceof Refused ? error.message : `stopped: ${error.code ?? error.name}`
      )
      return 1
    }
  )
}
