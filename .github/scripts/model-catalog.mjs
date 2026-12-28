import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const FILE = 'src/main/agent-cli-update/agent-cli-model-requirements.json'
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const ID_RE = /^[A-Za-z0-9._-]{1,128}$/
const NAME_RE = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,100}$/u
const VER_RE = /^\d+\.\d+\.\d+$/
const MIB = 1024 * 1024
export const SOURCES = {
  anthropic: { url: 'https://downloads.claude.ai/model-catalog/v1/catalog.json', limit: 4 * MIB },
  openai: {
    url: 'https://raw.githubusercontent.com/openai/codex/main/codex-rs/models-manager/models.json',
    limit: 4 * MIB
  },
  modelsdev: { url: 'https://models.dev/api.json', limit: 16 * MIB }
}
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const isStr = (v, re) => typeof v === 'string' && re.test(v)
const fail = (m) => {
  throw new Error(m)
}
const cmp = (a, b) => (a[0] ?? 0) - (b[0] ?? 0) || (a[1] ?? 0) - (b[1] ?? 0)
const minText = (a, v) => (v ? `requires ${a} below version ${v}` : 'no published minimum')
const claudeVer = (id) => {
  const n = id.replace(/^claude-(\d+(?:-\d+)?)-([a-z]+)(?=-\d{8}|\[|$)/, 'claude-$2-$1')
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[1m\])?$/.exec(n)
  return m ? { family: m[1], version: [Number(m[2]), Number(m[3] ?? 0)] } : null
}

async function fetchText(url, limit, signal, fetchFn = fetch) {
  const res = await fetchFn(url, { credentials: 'omit', redirect: 'error', signal })
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined)
    fail(`HTTP ${res.status}`)
  }
  const len = Number(res.headers?.get?.('content-length'))
  const chunks = Number.isFinite(len) && len > limit ? fail(`exceeds ${limit} bytes`) : []
  let total = 0
  for await (const c of res.body ?? [Buffer.from(await res.arrayBuffer())]) {
    total += c.byteLength
    chunks.push(total > limit ? fail(`exceeds ${limit} bytes`) : Buffer.from(c))
  }
  return Buffer.concat(chunks, total).toString('utf8')
}

const PARSERS = {
  anthropic(text) {
    const d = JSON.parse(text)
    const cc = d?.surfaces?.cc?.model_selector_config?.find?.((e) => e?.id === 'cc')
    const [models, warnings] =
      isObj(d) && Array.isArray(cc?.models) ? [[], []] : fail('bad Anthropic')
    for (const r of cc.models) {
      const p = isObj(r) && isStr(r.id, ID_RE) ? claudeVer(r.id) : null
      const [min, on, sec] = [r?.min_claude_code_version, r?.offered_on, r?.section]
      const ok = p && isStr(r.name, NAME_RE) && (sec === 'main' || sec === 'overflow')
      const meta = r?.runtime?.family === p?.family && (on === undefined || Array.isArray(on))
      if (!ok || !meta || (min != null && !isStr(min, VER_RE))) {
        warnings.push(`anthropic: skipped ${typeof r?.id === 'string' ? r.id : 'row'}`)
      } else if (!Array.isArray(on) || on.includes('first_party')) {
        const lv = r.runtime?.effort_levels
        const eff = Array.isArray(lv) ? EFFORTS.filter((e) => lv.includes(e)) : []
        const m = { id: r.id, name: r.name, runsFrom: min ?? null, family: p.family }
        models.push({ ...m, section: sec, efforts: eff, version: p.version })
      }
    }
    const ver = Number.isInteger(d.version) ? d.version : null
    return models.length ? { version: ver, models, warnings } : fail('empty Anthropic')
  },
  openai(text) {
    const d = JSON.parse(text)
    const [models, warnings] = Array.isArray(d?.models) ? [[], []] : fail('bad OpenAI')
    for (const r of d.models) {
      const min = r?.minimal_client_version
      const ok =
        isStr(r?.display_name, NAME_RE) && Number.isFinite(r?.priority) && isStr(min, VER_RE)
      if (!isObj(r) || !isStr(r.slug, ID_RE) || (r.visibility === 'list' && !ok)) {
        warnings.push(`openai: skipped ${typeof r?.slug === 'string' ? r.slug : 'row'}`)
      } else if (r.visibility === 'list') {
        const m = { id: r.slug, name: r.display_name, runsFrom: min, priority: r.priority }
        models.push({ ...m, up: r.upgrade != null })
      }
    }
    const top = models.filter((m) => !m.up).toSorted((a, b) => a.priority - b.priority)
    return models.length ? { models, topFive: top.slice(0, 5), warnings } : fail('empty OpenAI')
  },
  modelsdev(text) {
    const d = JSON.parse(text)
    const [a, o, g] = ['anthropic', 'openai', 'google'].map((p) => d?.[p]?.models)
    const [google, warnings] = isObj(a) && isObj(o) && isObj(g) ? [[], []] : fail('bad models.dev')
    for (const [id, m] of Object.entries(g)) {
      const keep = id.startsWith('gemini-') && !id.endsWith('-latest') && !id.includes('preview')
      if (!isObj(m) || !isStr(id, ID_RE) || !isStr(m.name, NAME_RE)) {
        warnings.push(`modelsdev: skipped ${id.slice(0, 40)}`)
      } else if (keep && m.tool_call === true && m.status !== 'deprecated' && m.status !== 'beta') {
        google.push({ id, name: m.name })
      }
    }
    return { anthropic: new Set(Object.keys(a)), openai: new Set(Object.keys(o)), google, warnings }
  }
}

const fmt = (doc) => {
  const flat = (m) => m.replace(/\s+/g, ' ').replace('[ ', '[').replace(' ]', ']')
  return `${JSON.stringify(doc, null, 2).replace(/"efforts": \[[\s\S]*?\]/g, flat)}\n`
}

const validCatalog = (doc, base) => {
  const rowOk = (r) => {
    const a =
      isObj(r) && typeof r.agent === 'string' && isStr(r.id, ID_RE) && isStr(r.name, NAME_RE)
    const b = isStr(r?.minVersion, VER_RE) && (r.runsFrom === null || isStr(r.runsFrom, VER_RE))
    return a && b && (r.listedFrom === undefined || isStr(r.listedFrom, VER_RE))
  }
  const usable = (r) =>
    r.agent === 'claude'
      ? claudeVer(r.id)?.family === r.family
      : r.agent === 'codex' && Boolean(r.runsFrom)
  const ids = new Set((doc?.models ?? []).map((r) => `${r.agent}:${r.id}`))
  const gOk =
    !doc?.google || (Array.isArray(doc.google) && doc.google.every((g) => isStr(g, ID_RE)))
  const ok =
    isObj(doc) && Array.isArray(doc.models) && doc.models.every(rowOk) && doc.models.some(usable)
  return ok && gOk && base.models.every((r) => ids.has(`${r.agent}:${r.id}`))
    ? doc
    : fail('invalid catalog')
}

export function buildCatalog(base, parsed) {
  const warnings = Object.values(parsed).flatMap((s) => s?.warnings ?? [])
  const [disc, newest, seen] = [new Map(), new Map(), new Set()]
  const note = (mk, id, name, status, min) => {
    const key = `${mk}:${id}`
    if (!disc.has(key)) {
      const md = mk !== 'google' && parsed.modelsdev?.[mk]?.has(id) ? ['opencode', 'omp', 'pi'] : []
      const baseAg = mk === 'anthropic' ? ['claude', ...md] : ['codex', ...md]
      const agents =
        mk === 'google' ? ['opencode', 'omp', 'pi', 'antigravity: not known yet'] : baseAg
      const url = SOURCES[mk === 'google' ? 'modelsdev' : mk].url
      disc.set(key, { key, id, name, url, agents, status, min })
    }
  }
  const anth = new Map((parsed.anthropic?.models ?? []).map((m) => [m.id, m]))
  const oai = new Map((parsed.openai?.models ?? []).map((m) => [m.id, m]))
  const cf = (m) => {
    const b = { runsFrom: m.runsFrom, family: m.family, section: m.section }
    return m.efforts.length ? { ...b, efforts: m.efforts } : b
  }
  const updated = base.models.map((row) => {
    seen.add(`${row.agent}:${row.id}`)
    const isCl = row.agent === 'claude'
    const v = isCl ? claudeVer(row.id) : null
    if (v && cmp(v.version, newest.get(v.family) ?? []) > 0) {
      newest.set(v.family, v.version)
    }
    const [src, map, mk] = isCl
      ? [parsed.anthropic, anth, 'anthropic']
      : [parsed.openai, oai, 'openai']
    const live = (isCl || row.agent === 'codex') && src ? map.get(row.id) : undefined
    if (!live) {
      return { ...row }
    }
    if (row.runsFrom !== live.runsFrom) {
      note(mk, row.id, row.name, 'update runsFrom', minText(row.agent, live.runsFrom))
    }
    return isCl ? { ...row, ...cf(live) } : { ...row, runsFrom: live.runsFrom }
  })
  const addedCl = (parsed.anthropic?.models ?? []).flatMap((m) => {
    const cur = newest.get(m.family)
    if (
      seen.has(`claude:${m.id}`) ||
      (m.section !== 'main' && (!cur || cmp(m.version, cur) <= 0))
    ) {
      return []
    }
    note(
      'anthropic',
      m.id,
      m.name,
      'missing (listedFrom unknown, omitted)',
      minText('claude', m.runsFrom)
    )
    const r = { agent: 'claude', id: m.id, name: m.name, minVersion: m.runsFrom ?? '0.0.0' }
    return [{ ...r, ...cf(m) }]
  })
  const addedOx = (parsed.openai?.topFive ?? []).flatMap((m) => {
    if (seen.has(`codex:${m.id}`)) {
      return []
    }
    note('openai', m.id, m.name, 'missing from picker file', minText('codex', m.runsFrom))
    return [
      { agent: 'codex', id: m.id, name: m.name, minVersion: m.runsFrom, runsFrom: m.runsFrom }
    ]
  })
  const idx = updated.findIndex((r) => r.agent === 'codex')
  const at = idx === -1 ? updated.length : idx
  const nextModels = [...updated.slice(0, at), ...addedCl, ...updated.slice(at), ...addedOx]
  const nextGoogle = [...(Array.isArray(base.google) ? base.google : [])]
  for (const m of parsed.modelsdev?.google ?? []) {
    if (!nextGoogle.includes(m.id)) {
      nextGoogle.push(m.id)
      note('google', m.id, m.name, 'known outside models[]', 'unknown')
    }
  }
  const doc = nextGoogle.length
    ? { models: nextModels, google: nextGoogle }
    : { models: nextModels }
  return { nextCatalog: validCatalog(doc, base), discoveries: [...disc.values()], warnings }
}

async function writeAtomic(path, data) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(tmp, data, { mode: 0o600 })
  await rename(tmp, path)
}

async function runAck(statePath, out) {
  const st = statePath
    ? JSON.parse(await readFile(statePath, 'utf8'))
    : fail('usage: ack --state <path>')
  const p = isObj(st?.pending) ? st.pending : fail('nothing pending')
  const reported = [...new Set([...(st.reported ?? []), ...(p.models ?? [])])]
  const failures = { ...st.failures }
  for (const s of p.incidents ?? []) {
    failures[s] = { streak: failures[s]?.streak ?? 3, reported: true }
  }
  const next = { ...st, reported, failures, pending: null }
  await writeAtomic(statePath, `${JSON.stringify(next, null, 2)}\n`)
  out('Acknowledged.')
  return 0
}

async function readState(statePath) {
  if (!statePath) {
    return { st: null, broken: false }
  }
  try {
    const raw = JSON.parse(await readFile(statePath, 'utf8'))
    if (isObj(raw) && Array.isArray(raw.reported) && isObj(raw.failures)) {
      return { st: raw, broken: false }
    }
    return { st: null, broken: true }
  } catch (e) {
    return { st: null, broken: e?.code !== 'ENOENT' }
  }
}

function trackFailures(prev, errors) {
  const [failures, incidents] = [{ ...prev }, []]
  for (const k of Object.keys(SOURCES)) {
    if (errors.has(k)) {
      const cur = failures[k] ?? { streak: 0, reported: false }
      failures[k] = { streak: cur.streak + 1, reported: cur.reported }
      if (cur.streak + 1 >= 3 && !cur.reported) {
        incidents.push(k)
      }
    } else if (failures[k]?.streak) {
      failures[k] = { streak: 0, reported: false }
    }
  }
  return { failures, incidents }
}

async function runWrite({ argv, filePath, baseText, nextText, summary, notes, errors, out }) {
  const errLines = [...errors].map(([k, v]) => `source-error: ${String(k)}: ${String(v)}`)
  const head = baseText === nextText ? ['Already up to date.'] : summary
  ;[...head, ...notes, ...errLines].forEach((l) => out(l))
  if (argv.includes('--apply') && baseText !== nextText) {
    await writeAtomic(filePath, nextText)
    out(`Wrote ${filePath}.`)
  } else if (baseText !== nextText) {
    out('Dry run only. Pass --apply to write.')
  }
  return 0
}

export async function run(argv, deps = {}) {
  const [fetchFn, cwd] = [deps.fetch ?? fetch, deps.cwd ?? process.cwd()]
  const out = deps.stdout ?? ((s) => process.stdout.write(`${s}\n`))
  const [cmd, flag] = [
    argv[0],
    (k) => (argv.includes(k) ? (argv[argv.indexOf(k) + 1] ?? null) : null)
  ]
  const [filePath, statePath] = [flag('--file') ?? join(cwd, FILE), flag('--state')]
  if (cmd === 'ack') {
    return runAck(statePath, out)
  }
  if (cmd !== 'check' && cmd !== 'write') {
    fail('usage: model-catalog.mjs <check|ack|write>')
  }

  const baseText = await readFile(filePath, 'utf8')
  const baseline = JSON.parse(baseText)
  const signal = AbortSignal.timeout(deps.deadlineMs ?? 45_000)
  const [parsed, errors] = [{}, new Map()]
  await Promise.all(
    Object.keys(SOURCES).map(async (k) => {
      try {
        parsed[k] = PARSERS[k](await fetchText(SOURCES[k].url, SOURCES[k].limit, signal, fetchFn))
      } catch (e) {
        errors.set(k, e instanceof Error ? e.message : String(e))
      }
    })
  )

  const { st, broken } = cmd === 'check' ? await readState(statePath) : { st: null, broken: false }
  const anthVer = parsed.anthropic?.version ?? null
  if (Number.isInteger(st?.anthropicVersion) && anthVer !== null && anthVer < st.anthropicVersion) {
    delete parsed.anthropic
    errors.set('anthropic', `version rollback ${anthVer} < ${st.anthropicVersion}`)
  }
  const built =
    Object.keys(parsed).length || cmd === 'check'
      ? buildCatalog(baseline, parsed)
      : fail('all sources failed')
  const nextText = fmt(built.nextCatalog)
  const notes = built.warnings.map((w) => `warning: ${w}`)
  const summary = built.discoveries.map((d) => `${d.key}: ${d.status} (${d.min})`)

  if (cmd === 'write') {
    return runWrite({ argv, filePath, baseText, nextText, summary, notes, errors, out })
  }

  const baseKeys = [
    ...baseline.models.map((r) => `${r.agent === 'claude' ? 'anthropic' : 'openai'}:${r.id}`),
    ...(baseline.google ?? []).map((g) => `google:${g}`)
  ]
  const reported = new Set([...(st?.reported ?? []), ...baseKeys])
  const newModels = built.discoveries.filter((d) => !reported.has(d.key))
  const { failures, incidents } = trackFailures(st?.failures, errors)
  if (statePath) {
    const anthropicVersion = parsed.anthropic?.version ?? st?.anthropicVersion ?? null
    const keys = newModels.map((m) => m.key)
    const pending = keys.length || incidents.length ? { models: keys, incidents } : null
    const next = broken
      ? { anthropicVersion, reported: [...reported, ...keys], failures: {}, pending: null }
      : { anthropicVersion, reported: [...reported], failures, pending }
    await writeAtomic(statePath, `${JSON.stringify(next, null, 2)}\n`)
    if (broken) {
      return 1
    }
  }
  if (!newModels.length && !incidents.length) {
    return 1
  }
  const blocks = newModels.map(
    (d) =>
      `${d.key} (${d.name})\n  source: ${d.url}\n  agents: ${d.agents.join(', ')}\n  picker: ${d.status}\n  minimum: ${d.min}`
  )
  const incLines = incidents.map(
    (s) => `source-incident: ${String(s)} failed 3 consecutive checks (${String(errors.get(s))})`
  )
  const addedM = built.nextCatalog.models.length - baseline.models.length
  const addedG = (built.nextCatalog.google?.length ?? 0) - (baseline.google?.length ?? 0)
  const changes =
    baseText !== nextText
      ? [`write would change: models[] ${addedM >= 0 ? `+${addedM}` : addedM}, google[] +${addedG}`]
      : []
  ;[...blocks, ...incLines, ...notes, ...changes].forEach((l) => out(l))
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await run(process.argv.slice(2)).catch((e) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`)
    return 1
  })
}
