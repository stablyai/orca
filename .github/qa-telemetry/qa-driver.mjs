#!/usr/bin/env node
// Cross-platform Playwright CDP test driver for desktop telemetry check (Antigravity suspension telemetry).
// Works on Linux, macOS, and Windows against a real built Orca app with packaged orca-terminal-host.

import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

function loadPlaywright() {
  const candidates = [
    process.env.QA_WORKTREE ? path.join(process.env.QA_WORKTREE, 'node_modules', 'playwright-core') : null,
    path.join(process.cwd(), 'node_modules', 'playwright-core'),
    'playwright-core'
  ].filter(Boolean)
  for (const c of candidates) {
    try {
      return require(c)
    } catch {}
  }
  throw new Error(`Could not load playwright-core from ${candidates.join(', ')}`)
}

const { chromium } = loadPlaywright()

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    if (k.startsWith('--')) {
      const name = k.slice(2)
      const val = argv[i + 1]
      if (val === undefined || val.startsWith('--')) out[name] = true
      else {
        out[name] = val
        i++
      }
    }
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
const mode = String(args.mode || '')
const runDir = path.resolve(String(args['run-dir'] || '.'))
const cdpPort = Number(args['cdp-port'])
const captureLog = args['capture-log'] ? path.resolve(String(args['capture-log'])) : path.join(runDir, 'telemetry-capture.jsonl')
const viewerCdpPort = args['viewer-cdp-port'] ? Number(args['viewer-cdp-port']) : null
const viewerCaptureLog = args['viewer-capture-log'] ? path.resolve(String(args['viewer-capture-log'])) : null
const resultPath = args.out ? path.resolve(String(args.out)) : path.join(runDir, `${mode}-result.json`)
const savedCountArg = args['saved-count'] !== undefined ? Number(args['saved-count']) : 3
const switchingArg = String(args.switching || 'on')
const proxyPort = args['proxy-port'] ? Number(args['proxy-port']) : null
const proxyPidFile = args['proxy-pid-file'] ? path.resolve(String(args['proxy-pid-file'])) : null

const repoPath = path.join(runDir, 'sample-project')
const eventsPath = path.join(runDir, 'agy-events.jsonl')
const scenarioPath = path.join(runDir, 'agy-scenario.json')
const statePath = path.join(runDir, 'case-state.json')
const MODEL_GEM = 'gemini-3-pro-m'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function b64u(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64url')
}

function makeAgyToken(tag, sub) {
  const idToken = `${b64u({ alg: 'RS256', typ: 'JWT' })}.${b64u({
    iss: 'https://accounts.google.com',
    sub,
    aud: 'fake-client-id',
    email: `acct-${tag}@example.invalid`,
    exp: 4102444800
  })}.fake_sig`
  return JSON.stringify({
    auth_method: 'consumer',
    unified: false,
    email: `acct-${tag}@example.invalid`,
    token: {
      access_token: `at-acct-${tag}`,
      refresh_token: `rt-acct-${tag}`,
      expiry: '2030-01-01T00:00:00Z',
      token_type: 'Bearer'
    },
    id_token: idToken
  })
}

function writeToken(targetRunDir, tag, sub) {
  const dir = path.join(targetRunDir, 'home', '.gemini', 'antigravity-cli')
  fs.mkdirSync(dir, { recursive: true })
  const tokenPath = path.join(dir, 'antigravity-oauth-token')
  fs.writeFileSync(tokenPath, makeAgyToken(tag, sub), { mode: 0o600 })
  if (process.platform === 'win32') {
    const user = process.env.USERNAME || 'runneradmin'
    execFileSync(
      'icacls',
      [
        dir,
        '/inheritance:r',
        '/grant:r',
        `${user}:(OI)(CI)(F)`,
        '/grant:r',
        '*S-1-5-18:(OI)(CI)(F)',
        '/grant:r',
        '*S-1-5-32-544:(OI)(CI)(F)'
      ],
      { stdio: 'ignore' }
    )
    execFileSync(
      'icacls',
      [
        tokenPath,
        '/inheritance:r',
        '/grant:r',
        `${user}:(F)`,
        '/grant:r',
        '*S-1-5-18:(F)',
        '/grant:r',
        '*S-1-5-32-544:(F)'
      ],
      { stdio: 'ignore' }
    )
  }
  const instPath = path.join(dir, 'installation_id')
  if (!fs.existsSync(instPath)) {
    fs.writeFileSync(instPath, '00000000-0000-4000-8000-000000000001\n', { mode: 0o600 })
  }
}

function readJsonl(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return []
  return fs
    .readFileSync(filePath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return { raw: line }
      }
    })
}

function readAgyEvents(filePath = eventsPath) {
  return readJsonl(filePath)
}

function readTelemetryEvents(filePath = captureLog) {
  return readJsonl(filePath).filter((r) => r.type === 'telemetry_event')
}

function readSuspensionEvents(filePath = captureLog) {
  return readTelemetryEvents(filePath).filter((r) => r.event === 'antigravity_access_suspended')
}

function readTelemetryRequests(filePath = captureLog) {
  return readJsonl(filePath).filter((r) => r.type === 'telemetry_request')
}

async function waitForCondition(fn, timeoutMs = 30_000, intervalMs = 200, desc = 'condition') {
  const deadline = Date.now() + timeoutMs
  let lastErr = null
  while (Date.now() < deadline) {
    try {
      const val = await fn()
      if (val) return val
    } catch (e) {
      lastErr = e
    }
    await sleep(intervalMs)
  }
  throw new Error(`Timed out waiting for ${desc}${lastErr ? `: ${lastErr.message}` : ''}`)
}

async function evalRetry(page, fn, arg) {
  for (let i = 0; i < 6; i++) {
    try {
      return await page.evaluate(fn, arg)
    } catch (e) {
      if (i < 5 && /Execution context was destroyed|Cannot find context/i.test(String(e?.message || e))) {
        await page.waitForFunction(() => Boolean(window.api?.runtime?.call), { timeout: 20_000 })
        await sleep(400)
        continue
      }
      throw e
    }
  }
}

async function rpc(page, method, params = {}, withOrch = false) {
  const payload = {
    method,
    params,
    ...(withOrch || method === 'agent.send'
      ? { orchestration: { contractVersion: 1, requestId: crypto.randomUUID() } }
      : {})
  }
  const res = await evalRetry(page, (p) => window.api.runtime.call(p), payload)
  if (!res || res.ok === false) {
    throw new Error(`RPC ${method} failed: ${JSON.stringify(res)}`)
  }
  return res.result ?? res.data ?? res
}

async function connectPage(port) {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
  const context = browser.contexts()[0]
  let page = context.pages()[0]
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(250)
    page = context.pages()[0]
  }
  if (!page) throw new Error(`No page found on CDP port ${port}`)
  await page.waitForFunction(() => Boolean(window.api?.runtime?.call && window.api?.repos && window.api?.settings), {
    timeout: 30_000
  })
  await sleep(1000)
  return { browser, page }
}

async function dismissPopups(page) {
  for (let round = 0; round < 2; round++) {
    for (const label of ['Not now', 'Got it', 'Keep Minimal', 'Use Chat UI', 'Skip', 'Dismiss', 'Close']) {
      try {
        const b = page.getByRole('button', { name: label, exact: true }).first()
        if (await b.isVisible().catch(() => false)) {
          await b.click({ force: true, timeout: 600 }).catch(() => {})
          await sleep(100)
        }
      } catch {}
    }
  }
}

async function configureSettings(page, { switching = 'on', optedIn = true } = {}) {
  const patch = {
    agentStatusHooksEnabled: true,
    nativeChatAutoContinueAfterUsageLimit: true,
    nativeChatAutoContinueAfterUsageLimitDefaultedOn: true,
    nativeChatProviders: { antigravity: true, claude: true, codex: true }
  }
  if (switching === 'off') {
    patch.automaticAccountSwitching = false
    patch.automaticAccountSwitchingByProvider = {}
  } else if (switching === 'on-agy-off') {
    patch.automaticAccountSwitching = true
    patch.automaticAccountSwitchingByProvider = { antigravity: false }
  } else {
    patch.automaticAccountSwitching = true
    patch.automaticAccountSwitchingByProvider = {}
  }
  await evalRetry(page, (p) => window.api.settings.set(p), patch)
  if (optedIn !== null && optedIn !== undefined) {
    await evalRetry(
      page,
      async (want) => {
        const cur = await window.api.telemetryGetConsentState?.()
        const isEnabled = cur?.effective === 'enabled'
        const isDisabled = cur?.effective === 'disabled'
        if (want && !isEnabled && window.api.telemetrySetOptIn) {
          await window.api.telemetrySetOptIn(true)
        } else if (!want && !isDisabled && window.api.telemetrySetOptIn) {
          await window.api.telemetrySetOptIn(false)
        }
      },
      optedIn
    )
  }
  await sleep(400)
}

async function seedAccountsAndRepo(page, targetRunDir, savedCount = 3) {
  const allDefs = [
    { tag: 'a', sub: '1001', name: 'Account A' },
    { tag: 'b', sub: '1002', name: 'Account B' },
    { tag: 'c', sub: '1003', name: 'Account C' }
  ]
  const ids = {}
  const defs = allDefs.slice(0, savedCount)
  for (const d of defs) {
    writeToken(targetRunDir, d.tag, d.sub)
    const added = await rpc(page, 'accounts.antigravityAddCurrent', { runtime: 'host' })
    const found = (added.accounts || []).find((a) => a.subject === d.sub)
    if (!found) throw new Error(`Failed to add ${d.name}: ${JSON.stringify(added)}`)
    ids[d.tag] = found.id
    await rpc(page, 'accounts.antigravityRename', {
      target: { runtime: 'host' },
      accountId: found.id,
      displayName: d.name
    })
  }
  if (defs.length > 1) {
    await rpc(page, 'accounts.antigravityReorder', {
      target: { runtime: 'host' },
      accountIds: defs.map((d) => ids[d.tag])
    })
  }
  if (defs.length >= 1) {
    await rpc(page, 'accounts.antigravitySelect', {
      target: { runtime: 'host' },
      accountId: ids.a
    })
  } else {
    // No saved accounts in Orca's vault, but agy itself has an unsaved token on disk so it can run.
    writeToken(targetRunDir, 'a', '1001')
    // Touch list once so we can see exact vault state if needed (note: prepareAntigravityAccountForLaunch also reads vault).
    await rpc(page, 'accounts.antigravityList', { runtime: 'host' }).catch(() => {})
  }
  const targetRepo = path.join(targetRunDir, 'sample-project')
  await evalRetry(page, (p) => window.api.repos.add({ path: p }), targetRepo)
  await sleep(1000)
  return ids
}

async function launchChat(page, targetRepoPath, promptText) {
  const launched = await rpc(page, 'agent.launch', {
    agent: 'antigravity',
    target: { kind: 'existing', worktree: `path:${targetRepoPath}` },
    surface: 'chat',
    sessionOptions: { model: MODEL_GEM },
    prompt: { text: promptText, delivery: 'submit' },
    presentation: 'focused'
  })
  const sessionId = launched?.outcome?.sessionId || launched?.sessionId
  if (!sessionId) throw new Error(`No sessionId from agent.launch: ${JSON.stringify(launched)}`)
  return sessionId
}

async function waitForChatIdle(page, sessionId, timeoutMs = 40_000) {
  const deadline = Date.now() + timeoutMs
  let lastShow = null
  while (Date.now() < deadline) {
    lastShow = await rpc(page, 'agent.show', { id: sessionId }).catch(() => null)
    const st = lastShow?.places?.[0]?.state ?? null
    if (st && st !== 'working' && st !== 'running') {
      return { state: st, show: lastShow }
    }
    await sleep(300)
  }
  return { state: lastShow?.places?.[0]?.state ?? 'timeout', show: lastShow, timedOut: true }
}

async function readChatSnapshot(page, sessionId) {
  const show = await rpc(page, 'agent.show', { id: sessionId }).catch(() => null)
  const items = await rpc(page, 'agent.read', { id: sessionId }).catch(() => null)
  await dismissPopups(page)
  const domSnippet = await evalRetry(page, () => {
    const text = document.body?.innerText || ''
    const lines = text
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
    return lines.filter((l) =>
      /disabled in this account|PERMISSION_DENIED|Terms of Service|403|Forbidden|Failed|Error|quota|Completed/i.test(l)
    )
  }).catch(() => [])
  return {
    state: show?.places?.[0]?.state ?? null,
    showSummary: show?.places?.[0] ?? null,
    readItems: items,
    domMatches: domSnippet
  }
}

async function launchTerminalAndRun(page, targetRepoPath, promptText, targetEventsPath = eventsPath) {
  const beforeLen = readAgyEvents(targetEventsPath).length
  const launched = await rpc(page, 'agent.launch', {
    agent: 'antigravity',
    target: { kind: 'existing', worktree: `path:${targetRepoPath}` },
    surface: 'terminal',
    sessionOptions: { model: MODEL_GEM },
    prompt: { text: promptText, delivery: 'submit' },
    presentation: 'focused'
  })
  const handle = launched?.outcome?.handle || launched?.handle || launched?.terminal?.handle
  if (!handle) throw new Error(`No terminal handle: ${JSON.stringify(launched)}`)
  const stopEv = await waitForCondition(
    () =>
      readAgyEvents(targetEventsPath)
        .slice(beforeLen)
        .find((e) => e.event === 'terminal/hook' && e.eventName === 'Stop'),
    45_000,
    250,
    'terminal Stop hook'
  )
  return { handle, stopEv }
}

async function checkTcpClosed(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port })
    sock.once('connect', () => {
      sock.destroy()
      resolve(false)
    })
    sock.once('error', () => {
      resolve(true)
    })
    setTimeout(() => {
      sock.destroy()
      resolve(true)
    }, 1500)
  })
}

async function runMode() {
  const { browser, page } = await connectPage(cdpPort)
  try {
    await dismissPopups(page)

    if (mode === 'case1-chat') {
      await configureSettings(page, { switching: 'on', optedIn: true })
      const ids = await seedAccountsAndRepo(page, runDir, 3)
      const sessionId = await launchChat(page, repoPath, 'SUSPEND_403_WARN Check chat suspension.')
      const settled = await waitForChatIdle(page, sessionId)
      await sleep(1000)
      const chatSnap = await readChatSnapshot(page, sessionId)
      const ev = await waitForCondition(
        () => {
          const all = readSuspensionEvents(captureLog)
          return all.length > 0 ? all : null
        },
        22_000,
        300,
        'antigravity_access_suspended telemetry event (chat)'
      )
      await sleep(1500)
      const allSusp = readSuspensionEvents(captureLog)
      const allReqs = readTelemetryRequests(captureLog)
      const out = {
        mode,
        pass:
          allSusp.length === 1 &&
          allSusp[0].properties?.saved_accounts === '2+' &&
          allSusp[0].properties?.automatic_switching === true &&
          allSusp[0].remoteAddress === '127.0.0.1',
        sessionId,
        ids,
        settledState: settled.state,
        chatSnap,
        suspensionCount: allSusp.length,
        suspensionEvents: allSusp,
        telemetryRequestCount: allReqs.length,
        firstRequestApiKey: allReqs[0]?.api_key ?? null
      }
      fs.writeFileSync(resultPath, JSON.stringify(out, null, 2))
      console.log(JSON.stringify(out))
      return
    }

    if (mode === 'case1-main-chat') {
      await configureSettings(page, { switching: 'on', optedIn: false })
      const ids = await seedAccountsAndRepo(page, runDir, 3)
      const sessionId = await launchChat(page, repoPath, 'SUSPEND_403_WARN Check chat suspension.')
      const settled = await waitForChatIdle(page, sessionId)
      await sleep(1000)
      const chatSnap = await readChatSnapshot(page, sessionId)
      const out = { mode, pass: true, sessionId, ids, settledState: settled.state, chatSnap }
      fs.writeFileSync(resultPath, JSON.stringify(out, null, 2))
      console.log(JSON.stringify(out))
      return
    }

    if (mode === 'case1b-403-then-tos') {
      await configureSettings(page, { switching: 'on', optedIn: true })
      const ids = await seedAccountsAndRepo(page, runDir, 3)
      const sessionId = await launchChat(page, repoPath, 'PLAIN_403_THEN_TOS_RPC Check 403 warning then TOS error.')
      const settled = await waitForChatIdle(page, sessionId)
      await sleep(1000)
      const chatSnap = await readChatSnapshot(page, sessionId)
      await waitForCondition(
        () => {
          const all = readSuspensionEvents(captureLog)
          return all.length > 0 ? all : null
        },
        22_000,
        300,
        'antigravity_access_suspended telemetry event (case1b 403-then-tos)'
      )
      await sleep(1500)
      const allSusp = readSuspensionEvents(captureLog)
      const errorEntries = (chatSnap?.readItems?.entries || []).filter((e) => e.kind === 'error')
      const out = {
        mode,
        pass:
          allSusp.length === 1 &&
          allSusp[0].properties?.saved_accounts === '2+' &&
          allSusp[0].properties?.automatic_switching === true &&
          allSusp[0].remoteAddress === '127.0.0.1' &&
          errorEntries.length === 1 &&
          errorEntries[0].text === '⚠ PERMISSION_DENIED (code 403): Forbidden',
        sessionId,
        ids,
        settledState: settled.state,
        chatSnap,
        suspensionCount: allSusp.length,
        suspensionEvents: allSusp
      }
      fs.writeFileSync(resultPath, JSON.stringify(out, null, 2))
      console.log(JSON.stringify(out))
      return
    }

    if (mode === 'case1b-main-403-then-tos') {
      await configureSettings(page, { switching: 'on', optedIn: false })
      const ids = await seedAccountsAndRepo(page, runDir, 3)
      const sessionId = await launchChat(page, repoPath, 'PLAIN_403_THEN_TOS_RPC Check 403 warning then TOS error.')
      const settled = await waitForChatIdle(page, sessionId)
      await sleep(1000)
      const chatSnap = await readChatSnapshot(page, sessionId)
      const out = { mode, pass: true, sessionId, ids, settledState: settled.state, chatSnap }
      fs.writeFileSync(resultPath, JSON.stringify(out, null, 2))
      console.log(JSON.stringify(out))
      return
    }

    if (mode === 'case2-terminal') {
      await configureSettings(page, { switching: 'on', optedIn: true })
      const ids = await seedAccountsAndRepo(page, runDir, 3)
      const { handle, stopEv } = await launchTerminalAndRun(page, repoPath, 'SUSPEND_403_WARN Check terminal suspension.')
      await waitForCondition(
        () => {
          const all = readSuspensionEvents(captureLog)
          return all.length > 0 ? all : null
        },
        22_000,
        300,
        'antigravity_access_suspended telemetry event (terminal)'
      )
      await sleep(1500)
      const allSusp = readSuspensionEvents(captureLog)
      const out = {
        mode,
        pass:
          allSusp.length === 1 &&
          allSusp[0].properties?.saved_accounts === '2+' &&
          allSusp[0].properties?.automatic_switching === true &&
          allSusp[0].remoteAddress === '127.0.0.1',
        handle,
        ids,
        stopEv,
        suspensionCount: allSusp.length,
        suspensionEvents: allSusp
      }
      fs.writeFileSync(resultPath, JSON.stringify(out, null, 2))
      console.log(JSON.stringify(out))
      return
    }

    if (mode === 'case3-boot1') {
      await configureSettings(page, { switching: 'on', optedIn: true })
      const ids = await seedAccountsAndRepo(page, runDir, 3)
      const sessionId = await launchChat(page, repoPath, 'SUSPEND_403_WARN Case 3 chat refusal.')
      await waitForChatIdle(page, sessionId)
      await waitForCondition(
        () => (readSuspensionEvents(captureLog).length >= 1 ? true : null),
        22_000,
        300,
        'first suspension event in case 3'
      )
      const { handle, stopEv } = await launchTerminalAndRun(page, repoPath, 'SUSPEND_403_WARN Case 3 terminal refusal.')
      await sleep(12_500)
      const allSusp = readSuspensionEvents(captureLog)
      fs.writeFileSync(statePath, JSON.stringify({ sessionId, handle, ids }, null, 2))
      const out = {
        mode,
        pass: allSusp.length === 1,
        sessionId,
        handle,
        stopEv,
        suspensionCount: allSusp.length,
        suspensionEvents: allSusp
      }
      fs.writeFileSync(resultPath, JSON.stringify(out, null, 2))
      console.log(JSON.stringify(out))
      return
    }

    if (mode === 'case3-boot2') {
      const prev = JSON.parse(fs.readFileSync(statePath, 'utf8'))
      // Reopen the old chat so history replays and view it in UI
      const show = await rpc(page, 'agent.show', { id: prev.sessionId }).catch(() => null)
      const read = await rpc(page, 'agent.read', { id: prev.sessionId }).catch(() => null)
      try {
        const card = page.locator('[data-worktree-card-hover-trigger]').first()
        if (await card.isVisible({ timeout: 2000 }).catch(() => false)) {
          await card.click({ force: true, timeout: 600 })
        }
      } catch {}
      await sleep(2000)
      // Also trigger another live suspension on the same day to confirm delivery rule persisted across restart
      await rpc(page, 'agent.send', { id: prev.sessionId, text: 'SUSPEND_403_WARN Case 3 after restart.' }).catch(() => {})
      await waitForChatIdle(page, prev.sessionId, 20_000).catch(() => {})
      await sleep(12_500)
      const allSusp = readSuspensionEvents(captureLog)
      const out = {
        mode,
        pass: allSusp.length === 1,
        reopenedSessionId: prev.sessionId,
        reopenedState: show?.places?.[0]?.state ?? null,
        readOk: Boolean(read),
        suspensionCount: allSusp.length,
        suspensionEvents: allSusp
      }
      fs.writeFileSync(resultPath, JSON.stringify(out, null, 2))
      console.log(JSON.stringify(out))
      return
    }

    if (mode === 'case4-values') {
      await configureSettings(page, { switching: switchingArg, optedIn: true })
      const ids = await seedAccountsAndRepo(page, runDir, savedCountArg)
      const sessionId = await launchChat(
        page,
        repoPath,
        `SUSPEND_403_WARN Values check saved=${savedCountArg} sw=${switchingArg}.`
      )
      await waitForChatIdle(page, sessionId)
      await waitForCondition(
        () => (readSuspensionEvents(captureLog).length >= 1 ? true : null),
        22_000,
        300,
        'suspension event for case4-values'
      )
      await sleep(1000)
      const allSusp = readSuspensionEvents(captureLog)
      const expectedSaved = savedCountArg === 0 ? '0' : savedCountArg === 1 ? '1' : '2+'
      const expectedSwitch = switchingArg === 'on'
      const got = allSusp[0]?.properties || {}
      const out = {
        mode,
        savedCountArg,
        switchingArg,
        expected: { saved_accounts: expectedSaved, automatic_switching: expectedSwitch },
        seen: { saved_accounts: got.saved_accounts, automatic_switching: got.automatic_switching },
        pass:
          allSusp.length === 1 &&
          got.saved_accounts === expectedSaved &&
          got.automatic_switching === expectedSwitch,
        ids,
        suspensionCount: allSusp.length,
        suspensionEvents: allSusp
      }
      fs.writeFileSync(resultPath, JSON.stringify(out, null, 2))
      console.log(JSON.stringify(out))
      return
    }

    if (mode === 'case5-negatives') {
      // Turn switching off so quota limit doesn't auto-switch to B during negative check
      await configureSettings(page, { switching: 'off', optedIn: true })
      const ids = await seedAccountsAndRepo(page, runDir, 3)
      // Use a fresh chat per negative prompt so a failed turn never holds or queues the next prompt.
      const negPrompts = [
        { token: 'ORDINARY_403', label: 'ordinary_403', text: 'ORDINARY_403 Negative 1 ordinary 403.' },
        { token: 'MISSING_PLAN', label: 'missing_plan', text: 'MISSING_PLAN Negative 2 missing plan.' },
        { token: 'QUOTA_EXHAUSTED_429', label: 'quota_exhausted_429', text: 'QUOTA_EXHAUSTED_429 Negative 3a exhausted 429.' },
        { token: 'QUOTA_LIMIT_NOTICE', label: 'quota_limit', text: 'QUOTA_LIMIT_NOTICE Negative 3b used-up limit.' },
        { token: 'NORMAL_REPLY_WITH_SENTENCE', label: 'normal_reply_with_sentence', text: 'NORMAL_REPLY_WITH_SENTENCE Negative 4 normal reply.' }
      ]
      const sessionIds = []
      for (const item of negPrompts) {
        const beforeLen = readAgyEvents(eventsPath).length
        const sid = await launchChat(page, repoPath, item.text)
        sessionIds.push(sid)
        await waitForCondition(
          () =>
            readAgyEvents(eventsPath)
              .slice(beforeLen)
              .find((e) => e.event === 'session/prompt' && e.action === item.label),
          35_000,
          250,
          `negative chat prompt ${item.label}`
        )
        await waitForChatIdle(page, sid)
      }
      // Also run ordinary 403 in terminal
      const t1 = await launchTerminalAndRun(page, repoPath, 'ORDINARY_403 Terminal ordinary 403.')
      await sleep(12_500)
      const allEvents = readTelemetryEvents(captureLog)
      const allSusp = readSuspensionEvents(captureLog)
      const agyPrompts = readAgyEvents(eventsPath).filter(
        (e) => e.event === 'session/prompt' || e.event === 'terminal/prompt'
      )
      const seenLabels = new Set(agyPrompts.map((e) => e.action))
      const allExpectedSeen = negPrompts.every((p) => seenLabels.has(p.label))
      const out = {
        mode,
        pass: allSusp.length === 0 && allExpectedSeen && agyPrompts.length >= 6 && allEvents.length > 0,
        ids,
        sessionIds,
        terminalStop: t1.stopEv,
        promptActions: agyPrompts.map((e) => e.action),
        totalTelemetryEvents: allEvents.length,
        telemetryEventNames: allEvents.map((e) => e.event),
        suspensionCount: allSusp.length,
        suspensionEvents: allSusp
      }
      fs.writeFileSync(resultPath, JSON.stringify(out, null, 2))
      console.log(JSON.stringify(out))
      return
    }

    if (mode === 'case6-sharing-off') {
      await configureSettings(page, { switching: 'on', optedIn: false })
      const ids = await seedAccountsAndRepo(page, runDir, 3)
      const sessionId = await launchChat(page, repoPath, 'SUSPEND_403_WARN Sharing off chat.')
      await waitForChatIdle(page, sessionId)
      const t1 = await launchTerminalAndRun(page, repoPath, 'SUSPEND_403_WARN Sharing off terminal.')
      await sleep(12_500)
      const allEvents = readTelemetryEvents(captureLog)
      const allReqs = readTelemetryRequests(captureLog)
      const allSusp = readSuspensionEvents(captureLog)
      const out = {
        mode,
        pass: allSusp.length === 0 && allReqs.length === 0,
        ids,
        sessionId,
        terminalStop: t1.stopEv,
        telemetryRequestCount: allReqs.length,
        totalTelemetryEvents: allEvents.length,
        suspensionCount: allSusp.length
      }
      fs.writeFileSync(resultPath, JSON.stringify(out, null, 2))
      console.log(JSON.stringify(out))
      return
    }

    if (mode === 'case8-paired') {
      if (!viewerCdpPort || !viewerCaptureLog) {
        throw new Error('case8-paired requires --viewer-cdp-port and --viewer-capture-log')
      }
      const { browser: viewerBrowser, page: viewerPage } = await connectPage(viewerCdpPort)
      try {
        await dismissPopups(viewerPage)
        await configureSettings(page, { switching: 'on', optedIn: true })
        await configureSettings(viewerPage, { switching: 'on', optedIn: true })
        const ids = await seedAccountsAndRepo(page, runDir, 3)
        // Create loopback runtime pairing offer on Host
        const offer = await rpc(page, 'pairing.createOffer', {
          scope: 'runtime',
          address: '127.0.0.1'
        })
        if (!offer?.available || !offer?.pairingUrl) {
          throw new Error(`Host failed to create pairing offer: ${JSON.stringify(offer)}`)
        }
        // Pair Viewer to Host over loopback
        const paired = await evalRetry(
          viewerPage,
          (a) => window.api.runtimeEnvironments.verifyAndAddFromPairingCode(a),
          { name: 'paired-host', pairingCode: offer.pairingUrl, allowLoopback: true }
        )
        if (!paired || paired.ok === false) {
          throw new Error(`Viewer pairing failed: ${JSON.stringify(paired)}`)
        }
        await evalRetry(viewerPage, () => window.api.runtimeEnvironments.connect({ selector: 'paired-host' }))
        await sleep(1500)
        // Launch Antigravity chat on paired Host from Viewer
        const launched = await evalRetry(
          viewerPage,
          (a) => window.api.runtimeEnvironments.call(a),
          {
            selector: 'paired-host',
            method: 'agent.launch',
            params: {
              agent: 'antigravity',
              target: { kind: 'existing', worktree: `path:${repoPath}` },
              surface: 'chat',
              sessionOptions: { model: MODEL_GEM },
              prompt: { text: 'SUSPEND_403_WARN Paired computer refusal.', delivery: 'submit' },
              presentation: 'focused'
            }
          }
        )
        const remoteSessionId =
          launched?.result?.outcome?.sessionId ||
          launched?.result?.sessionId ||
          launched?.outcome?.sessionId ||
          launched?.sessionId
        if (!remoteSessionId) {
          throw new Error(`No remoteSessionId from paired launch: ${JSON.stringify(launched)}`)
        }
        // Wait for remote session to settle and read it from Viewer
        await waitForChatIdle(page, remoteSessionId)
        const viewerRead = await evalRetry(
          viewerPage,
          (a) => window.api.runtimeEnvironments.call(a),
          { selector: 'paired-host', method: 'agent.show', params: { id: remoteSessionId } }
        ).catch(() => null)
        // Wait for Host to emit event + extra flush interval for Viewer to be sure Viewer emits 0
        await waitForCondition(
          () => (readSuspensionEvents(captureLog).length >= 1 ? true : null),
          22_000,
          300,
          'Host antigravity_access_suspended event'
        )
        await sleep(12_500)
        const hostSusp = readSuspensionEvents(captureLog)
        const viewerSusp = readSuspensionEvents(viewerCaptureLog)
        const viewerAll = readTelemetryEvents(viewerCaptureLog)
        const out = {
          mode,
          pass:
            hostSusp.length === 1 &&
            viewerSusp.length === 0 &&
            hostSusp[0].properties?.saved_accounts === '2+' &&
            hostSusp[0].properties?.automatic_switching === true,
          ids,
          remoteSessionId,
          viewerSawState: viewerRead?.result?.places?.[0]?.state ?? null,
          hostSuspensionCount: hostSusp.length,
          hostSuspensionEvents: hostSusp,
          viewerSuspensionCount: viewerSusp.length,
          viewerTotalTelemetryEvents: viewerAll.length,
          viewerEventNames: viewerAll.map((e) => e.event)
        }
        fs.writeFileSync(resultPath, JSON.stringify(out, null, 2))
        console.log(JSON.stringify(out))
        return
      } finally {
        await viewerBrowser.close().catch(() => {})
      }
    }

    if (mode === 'case9-healthy') {
      await configureSettings(page, { switching: 'on', optedIn: false })
      const ids = await seedAccountsAndRepo(page, runDir, 3)
      // 1) Healthy chat on Account A
      const chat1 = await launchChat(page, repoPath, 'HEALTHY_TURN Healthy chat check.')
      const chat1Idle = await waitForChatIdle(page, chat1)
      // 2) Healthy terminal on Account A
      const term1 = await launchTerminalAndRun(page, repoPath, 'HEALTHY_TURN Healthy terminal check.')
      // 3) Automatic switch at limit: A hits limit on TRIGGER_A, B is healthy
      const now = Date.now()
      fs.writeFileSync(
        scenarioPath,
        JSON.stringify(
          {
            accounts: {
              A: { limitOnToken: 'TRIGGER_A', limitResetTargetMs: now + 4 * 3600 * 1000 },
              B: { usageRemainingFraction: 0.85 },
              C: { usageRemainingFraction: 0.85 }
            }
          },
          null,
          2
        )
      )
      await evalRetry(page, async () => {
        await window.api.rateLimits?.refreshAntigravity?.().catch(() => {})
        await window.api.rateLimits?.fetchInactiveAntigravityAccounts?.(true).catch(() => {})
      })
      await sleep(1500)
      const chat2 = await launchChat(page, repoPath, 'HEALTHY_TURN Seed before limit.')
      await waitForChatIdle(page, chat2)
      await rpc(page, 'agent.send', { id: chat2, text: 'TRIGGER_A Hit quota limit now.' })
      const switchedReply = await waitForCondition(
        () =>
          readAgyEvents(eventsPath).find(
            (e) => e.account === 'B' && e.event === 'session/prompt' && e.action === 'reply'
          ),
        45_000,
        250,
        'automatic switch continuation reply on Account B'
      )
      const listAfter = await rpc(page, 'accounts.antigravityList', { runtime: 'host' })
      const evs = readAgyEvents(eventsPath)
      const out = {
        mode,
        pass:
          chat1Idle.state !== 'timeout' &&
          evs.some((e) => e.account === 'A' && e.event === 'session/prompt' && e.action === 'reply') &&
          evs.some((e) => e.account === 'A' && e.event === 'terminal/prompt' && e.action === 'reply') &&
          Boolean(switchedReply) &&
          listAfter.activeAccountId === ids.b,
        ids,
        chat1State: chat1Idle.state,
        term1Stop: term1.stopEv,
        switchedReply,
        activeAccountAfterSwitch: listAfter.activeAccountId === ids.b ? 'B' : listAfter.activeAccountId
      }
      fs.writeFileSync(resultPath, JSON.stringify(out, null, 2))
      console.log(JSON.stringify(out))
      return
    }

    if (mode === 'forced-failure') {
      await configureSettings(page, { switching: 'on', optedIn: true })
      const ids = await seedAccountsAndRepo(page, runDir, 3)
      // Stop the capture proxy so 127.0.0.1:<proxyPort> refuses connections BEFORE refusal
      if (proxyPidFile && fs.existsSync(proxyPidFile)) {
        const pid = Number(fs.readFileSync(proxyPidFile, 'utf8').trim())
        if (pid > 0) {
          try {
            process.kill(pid, 'SIGTERM')
          } catch {}
        }
      }
      let proxyDown = true
      if (proxyPort) {
        proxyDown = await waitForCondition(() => checkTcpClosed(proxyPort), 8000, 200, 'capture proxy down')
      }
      // 1) Chat refusal while capture server is down, followed by healthy follow-up turn
      const sessionId = await launchChat(page, repoPath, 'SUSPEND_403_WARN Forced failure chat.')
      const chatRefused = await waitForChatIdle(page, sessionId)
      const beforeChatFollowup = readAgyEvents(eventsPath).length
      await rpc(page, 'agent.send', { id: sessionId, text: 'HEALTHY_TURN Chat still works after refusal.' })
      const chatFollowup = await waitForCondition(
        () =>
          readAgyEvents(eventsPath)
            .slice(beforeChatFollowup)
            .find((e) => e.event === 'session/prompt' && e.action === 'reply'),
        30_000,
        250,
        'healthy chat follow-up after forced failure'
      )
      await waitForChatIdle(page, sessionId)
      // 2) Terminal refusal while capture server is down, followed by healthy follow-up turn
      const { handle, stopEv } = await launchTerminalAndRun(page, repoPath, 'SUSPEND_403_WARN Forced failure terminal.')
      const beforeTermFollowup = readAgyEvents(eventsPath).length
      await rpc(page, 'terminal.send', {
        terminal: handle,
        text: 'HEALTHY_TURN Terminal still works after refusal.',
        enter: true
      })
      const termFollowup = await waitForCondition(
        () =>
          readAgyEvents(eventsPath)
            .slice(beforeTermFollowup)
            .find((e) => e.event === 'terminal/hook' && e.eventName === 'Stop' && e.terminationReason === 'COMPLETED'),
        30_000,
        250,
        'healthy terminal follow-up after forced failure'
      )
      const aliveCheck = await rpc(page, 'accounts.antigravityList', { runtime: 'host' })
      const out = {
        mode,
        pass:
          Boolean(proxyDown) &&
          chatRefused.state !== 'timeout' &&
          Boolean(chatFollowup) &&
          Boolean(stopEv) &&
          Boolean(termFollowup) &&
          Boolean(aliveCheck),
        ids,
        proxyDown,
        chatRefusedState: chatRefused.state,
        chatFollowup,
        terminalRefusedStop: stopEv,
        terminalFollowupStop: termFollowup
      }
      fs.writeFileSync(resultPath, JSON.stringify(out, null, 2))
      console.log(JSON.stringify(out))
      return
    }

    throw new Error(`Unknown mode: ${mode}`)
  } finally {
    await browser.close().catch(() => {})
  }
}

runMode().catch((err) => {
  console.error(err)
  try {
    fs.writeFileSync(
      resultPath,
      JSON.stringify({ mode, pass: false, error: String(err?.stack || err) }, null, 2)
    )
  } catch {}
  process.exit(1)
})
