// Grants permissions once, then checks every update, fallback and rollback keeps them. CI runners only.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const APP_ID = 'com.stablyai.orca'
const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
const SYSTEM_DB = '/Library/Application Support/com.apple.TCC/TCC.db'
const USER_DB = join(homedir(), 'Library/Application Support/com.apple.TCC/TCC.db')
const ALLOWED = 2
const DENIED = 0
/** Camera, Contacts and the rest stay undecided, so a lost or invented decision would show. */
const ALL_GRANTS = [
  [SYSTEM_DB, 'Accessibility', ALLOWED],
  [SYSTEM_DB, 'ScreenCapture', ALLOWED],
  [SYSTEM_DB, 'ListenEvent', DENIED],
  [SYSTEM_DB, 'SystemPolicyAllFiles', ALLOWED],
  [USER_DB, 'SystemPolicyDesktopFolder', ALLOWED],
  [USER_DB, 'SystemPolicyDocumentsFolder', DENIED],
  [USER_DB, 'SystemPolicyDownloadsFolder', ALLOWED],
  [USER_DB, 'SystemPolicyRemovableVolumes', ALLOWED],
  [USER_DB, 'Microphone', ALLOWED],
  [USER_DB, 'Calendar', DENIED],
  [USER_DB, 'AppleEvents', ALLOWED]
]
const read = (program, args) =>
  execFileSync(program, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
const sh = (script) => read('/bin/sh', ['-c', script])
const sql = (db, statement) => read('sudo', ['/usr/bin/sqlite3', db, statement])

/** A macOS 27 runner has no per-user file where older ones keep it. */
const DATABASES = [SYSTEM_DB, USER_DB].filter((db) => {
  try {
    sql(db, 'SELECT count(*) FROM access;')
    return true
  } catch {
    console.log(`[privacy] FINDING no ${db}\n${sh(`sudo ls -la "${join(db, '..')}" 2>&1 || true`)}`)
    return false
  }
})
const GRANTS =
  process.platform === 'darwin' ? ALL_GRANTS.filter(([db]) => DATABASES.includes(db)) : []

function requirementBlob(scratch, target) {
  const requirement = sh(`/usr/bin/codesign -d -r- "${target}" 2>/dev/null`)
    .split('designated => ')[1]
    .trim()
  const blob = join(scratch, 'csreq.bin')
  read('/usr/bin/csreq', ['-r', `=${requirement}`, '-b', blob])
  return readFileSync(blob).toString('hex')
}

/** One row per permission for the app's designated requirement, as System Settings writes them. */
export function grant(scratch, appPath) {
  const orca = requirementBlob(scratch, appPath)
  const finder = requirementBlob(scratch, '/System/Library/CoreServices/Finder.app')
  for (const [db, service, decision] of GRANTS) {
    const target =
      service === 'AppleEvents' ? [`'com.apple.finder'`, `X'${finder}'`] : [`'UNUSED'`, 'NULL']
    sql(
      db,
      `INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, csreq, flags, indirect_object_identifier_type, indirect_object_identifier, indirect_object_code_identity) VALUES ('kTCCService${service}', '${APP_ID}', 0, ${decision}, 4, 1, X'${orca}', 0, 0, ${target.join(', ')});`
    )
  }
  sh('sudo /usr/bin/killall tccd || true; sleep 2')
}

/** Every Orca row, which is what System Settings lists. */
export const privacyRows = () =>
  DATABASES.flatMap((db) =>
    sql(
      db,
      "SELECT service, client, auth_value, hex(csreq) FROM access WHERE client LIKE '%orca%' ORDER BY 1, 2;"
    )
      .split('\n')
      .filter(Boolean)
  )
/** Background items as Login Items & Extensions records them. */
function loginItems() {
  const dump = sh('sudo /usr/bin/sfltool dumpbtm')
  assert.match(dump, /Records for UID/, 'the background item list is readable')
  return dump
    .split('\n')
    .filter((line) => /orca/i.test(line))
    .map((line) => line.trim())
    .sort()
}

/** Opened by the runner, the app would borrow the runner's permissions; a launchd job answers for itself. */
async function openAsItsOwnApp(app, args, reportPath, env) {
  const label = `orca-privacy-proof.${Date.now()}`
  const service = `gui/${process.getuid()}/${label}`
  const job = `${reportPath}.plist`
  const log = `${reportPath}.log`
  writeFileSync(
    job,
    JSON.stringify({
      Label: label,
      ProgramArguments: [join(app, 'Contents/MacOS/Orca'), ...args, reportPath],
      EnvironmentVariables: env,
      RunAtLoad: true,
      StandardOutPath: log,
      StandardErrorPath: log
    })
  )
  read('/usr/bin/plutil', ['-convert', 'xml1', job])
  read('/bin/launchctl', ['bootstrap', `gui/${process.getuid()}`, job])
  const startedAt = performance.now()
  const isRunning = () =>
    / state = running|\tstate = running|xpcproxy/.test(
      sh(`/bin/launchctl print ${service} || true`)
    )
  // Ends when the app does, so a slow runner is not mistaken for a stuck one.
  while (!existsSync(reportPath) && isRunning() && performance.now() - startedAt < 600_000) {
    await delay(500)
  }
  const waited = `${Math.round((performance.now() - startedAt) / 1000)} s`
  console.log(`[privacy] the app answered after ${waited}`)
  if (!existsSync(reportPath)) {
    console.log(sh(`/bin/launchctl print ${service} || true`))
    console.log(
      sh(`/usr/bin/sample $(/usr/bin/pgrep -f '${reportPath}' | head -1) 3 2>&1 | head -80 || true`)
    )
  }
  sh(`sleep 1; /bin/launchctl bootout ${service} || true`)
  console.log(readFileSync(log, 'utf8'))
  const report = JSON.parse(readFileSync(reportPath, 'utf8'))
  assert.equal(report.error, undefined)
  return report
}

/** Installs an app layout, runs one phase in it and returns what macOS decided and recorded. */
function createObserver({ scratch, proof, sources }) {
  const probe = join(scratch, 'privacy-probe')
  read('/usr/bin/swiftc', [
    '-O',
    '-o',
    probe,
    join(import.meta.dirname, 'macos-privacy-probe.swift')
  ])
  const installed = join(scratch, 'installed', 'Orca.app')
  mkdirSync(join(scratch, 'installed'))
  // Running the two source apps may have registered them; only the installed one should count.
  for (const source of sources) {
    sh(`${LSREGISTER} -u '${source}' || true`)
  }
  return async (name, layout, phase) => {
    rmSync(installed, { recursive: true, force: true })
    read('/bin/cp', ['-cR', layout, installed])
    read(LSREGISTER, ['-f', installed])
    const reportPath = join(scratch, `privacy-${name}.json`)
    const report = await openAsItsOwnApp(installed, [proof, installed, phase], reportPath, {
      NEW: process.env.NEW,
      ORCA_PRIVACY_PROBE: probe,
      ORCA_PROOF_ASSETS: process.env.ORCA_PROOF_ASSETS,
      RUNNER_TEMP: scratch,
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      ELECTRON_RUN_AS_NODE: '1'
    })
    assert.deepEqual(report.firstRunPrivacyLog ?? [], [], `${name}: the first run asks for nothing`)
    assert.deepEqual(report.helpers.retired, [], `${name}: a retired copy leaves no registration`)
    const state = { name, ...report, loginItems: loginItems() }
    console.log(`[privacy] ${JSON.stringify(state)}`)
    for (const [asker, answer] of Object.entries(report.askers)) {
      assert.equal(
        answer.resolvesTo,
        installed,
        `${name}: ${APP_ID} resolves to the app for ${asker}`
      )
    }
    return state
  }
}

const decisionsOf = (state) =>
  Object.fromEntries(
    Object.entries(state.askers).map(([asker, answer]) => [asker, answer.decisions])
  )

/** Later than this is reported: these entries normally show within seconds. */
const LATE_LOG_ENTRY_MS = 10_000
/** Runners lose about one entry in six on either runtime, so only a wrong entry fails, never a missing one. */
function checkLogEntry(state) {
  const { firstEntryMs, otherEntries } = state.privacyLog
  if (firstEntryMs === undefined) {
    console.log(
      `[privacy] FINDING ${state.name}: no log entry names the helper\n${otherEntries.join('\n')}`
    )
  } else if (firstEntryMs > LATE_LOG_ENTRY_MS) {
    console.log(`[privacy] FINDING ${state.name}: first log entry after ${firstEntryMs} ms`)
  }
  for (const identity of loggedIdentities(state)) {
    assert.equal(identity, `${APP_ID} this daemon`, `${state.name}: the log names this daemon`)
  }
}

export function promptsSince(startedAt) {
  const since = startedAt.toISOString().slice(0, 19).replace('T', ' ')
  return sh(
    `TZ=UTC /usr/bin/log show --start '${since}+0000' --info --style compact --predicate 'process == "tccd" AND eventMessage CONTAINS "PROMPT"' 2>/dev/null | grep -i orca || true`
  )
}

/** Who macOS logged as responsible for the terminal's checks: identifier, and whether it is this daemon. */
function loggedIdentities({ askers, privacyLog }) {
  const expected = askers.terminal.responsible
  return [
    ...new Set(
      privacyLog.entries.flatMap((line) =>
        [
          ...line.matchAll(
            /responsible=\{TCCDProcess: identifier=([^,]+), pid=(\d+)[^}]*?binary_path=([^},]+)/g
          )
        ].map(
          ([, identifier, pid, path]) =>
            `${identifier} ${pid === String(privacyLog.daemonPid) && path === expected ? 'this daemon' : `${pid} ${path}`}`
        )
      )
    )
  ]
}

/** Many first checks on each runtime, since one good run cannot settle a rare difference. */
export async function repeatFirstPrivacyChecks({ scratch, proof, next }) {
  const observe = createObserver({ scratch, proof, sources: [next] })
  const results = []
  // `new` forgets every Orca decision first; `known` is an app that has asked before.
  for (const history of ['new', 'known']) {
    if (history === 'known') {
      await observe('known-setup', next, 'privacy-node')
    }
    for (let pair = 0; pair < 10; pair++) {
      for (const runtime of pair % 2 === 0 ? ['node', 'bun-jit'] : ['bun-jit', 'node']) {
        if (history === 'new') {
          for (const db of DATABASES) {
            sql(db, `DELETE FROM access WHERE client = '${APP_ID}';`)
          }
          sh('sudo /usr/bin/killall tccd || true; sleep 2')
        }
        const before = privacyRows()
        const startedAt = new Date(Date.now() - 1_000)
        const state = await observe(`${history}-${pair}-${runtime}`, next, `privacy-${runtime}`)
        checkLogEntry(state)
        const result = {
          history,
          pair,
          runtime,
          entryMs: state.privacyLog.firstEntryMs,
          logged: loggedIdentities(state),
          decisions: decisionsOf(state),
          newRows: privacyRows().filter((row) => !before.includes(row)),
          loginItems: state.loginItems,
          prompts: promptsSince(startedAt)
        }
        results.push(result)
        console.log(`[privacy-repeat] ${JSON.stringify(result)}`)
        if (pair === 0) {
          console.log(`[privacy-repeat] raw ${state.privacyLog.entries.slice(0, 3).join('\n')}`)
        }
      }
    }
  }
  const problems = []
  for (const result of results) {
    const name = `${result.history}-${result.pair}-${result.runtime}`
    const node = results.find(
      (other) => other.history === result.history && other.runtime === 'node'
    )
    if (result.prompts !== '') {
      problems.push(`${name}: prompted`)
    }
    for (const key of ['decisions', 'newRows', 'loginItems']) {
      if (JSON.stringify(result[key]) !== JSON.stringify(node[key])) {
        problems.push(`${name}: ${key} differ from Node's first`)
      }
    }
  }
  assert.deepEqual(problems, [])
  console.log(`[privacy-repeat] ok: ${results.length} first checks alike`)
}

function assertSame(states) {
  for (const state of states.slice(1)) {
    assert.deepEqual(
      decisionsOf(state),
      decisionsOf(states[0]),
      `${state.name} keeps every decision`
    )
    assert.deepEqual(state.loginItems, states[0].loginItems, `${state.name} keeps the login items`)
    assert.deepEqual(state.helpers, states[0].helpers, `${state.name} registers the same helpers`)
  }
  console.log(`[privacy] ok: ${states.map(({ name }) => name).join(', ')} decide alike`)
}

/** Grants to `app`, then requires every observed state to keep exactly those decisions and entries. */
async function proveGrantsKept(scratch, app, startedAt, observeStates) {
  read('/bin/cp', ['-cR', app, join(scratch, 'granting.app')])
  grant(scratch, join(scratch, 'granting.app'))
  const rows = privacyRows()
  for (const [, service] of GRANTS) {
    assert.equal(rows.filter((row) => row.startsWith(`kTCCService${service}|`)).length, 1, service)
  }
  const states = await observeStates()
  assertSame(states)
  const { decisions } = states[0].askers.terminal
  const words = { [ALLOWED]: 'granted', [DENIED]: 'denied' }
  for (const [, service, decision] of GRANTS) {
    const key = service === 'AppleEvents' ? 'AutomationFinder' : service
    assert.equal(decisions[key], words[decision], `the ${service} row reaches a terminal`)
  }
  assert.deepEqual(privacyRows(), rows, 'no entry was added, renamed or changed')
  const prompts = promptsSince(startedAt)
  writeFileSync(join(scratch, 'privacy-prompts.log'), prompts)
  assert.equal(prompts, '', `no permission prompt was raised: ${prompts}`)
  console.log(`[privacy] ok: ${rows.length} entries unchanged, no prompt, one ${APP_ID} app`)
}

function createCheckedObserver(options) {
  const observe = createObserver(options)
  return async (...args) => {
    const state = await observe(...args)
    checkLogEntry(state)
    return state
  }
}

/** One round, for pull requests on slow runners: JIT keeps what Node was granted. */
export async function provePrivacyOnce({ scratch, proof, app }) {
  const observe = createCheckedObserver({ scratch, proof, sources: [app] })
  await proveGrantsKept(scratch, app, new Date(Date.now() - 1_000), async () => [
    await observe('node', app, 'privacy-node'),
    await observe('node-to-bun', app, 'privacy-bun-jit')
  ])
}

export async function provePrivacyAcrossUpdates({ scratch, proof, released, next }) {
  const observe = createCheckedObserver({ scratch, proof, sources: [released, next] })
  const startedAt = new Date(Date.now() - 1_000)
  // The first accessibility check an app ever makes turns "undecided" into "denied", on any runtime.
  await observe('first-question', released, 'privacy-node')
  const asked = privacyRows()
  assertSame([
    await observe('ungranted-released-node', released, 'privacy-node'),
    await observe('ungranted-node', next, 'privacy-node'),
    await observe('ungranted-bun', next, 'privacy-bun-jit')
  ])
  assert.deepEqual(privacyRows(), asked, 'only the released app asked for anything')
  await proveGrantsKept(scratch, released, startedAt, async () => [
    await observe('released-node', released, 'privacy-node'),
    await observe('update-to-node', next, 'privacy-node'),
    await observe('node-to-bun', next, 'privacy-bun-jit'),
    await observe('bun-falls-back-to-node', next, 'privacy-fallback'),
    await observe('rollback-to-released', released, 'privacy-node')
  ])
}
