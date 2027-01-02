import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeRecordedCodexSession } from './recorded-codex-session.mjs'

/** Everyday queries for the order recorder; the plain smoke only proves that a scan works. */
const RECORDED_USAGE_CALLS = [
  { method: 'claudeUsage:refresh', params: { force: true } },
  { method: 'codexUsage:setEnabled', params: { enabled: true } },
  { method: 'codexUsage:refresh', params: { force: true } },
  ...['claudeUsage', 'codexUsage'].flatMap((usage) => [
    ...['7d', '30d', 'all'].map((range) => ({
      method: `${usage}:getSnapshot`,
      params: { scope: 'all', range }
    })),
    ...['model', 'project'].map((kind) => ({
      method: `${usage}:getBreakdown`,
      params: { scope: 'all', range: 'all', kind }
    }))
  ])
]

const isCompletedScan = (state) => !state?.lastScanError && Boolean(state?.lastScanCompletedAt)

/** Enough history that the saved usage cache is compressed, as it is for real histories. */
function writeRecordedClaudeHistory(projects) {
  for (let session = 0; session < 40; session++) {
    const sessionId = `recorded-${session}`
    const rows = Array.from({ length: 40 }, (_, turn) =>
      JSON.stringify({
        type: 'assistant',
        sessionId,
        timestamp: new Date(Date.now() - session * 86_400_000 - turn * 60_000).toISOString(),
        cwd: `/repo/app-${session % 7}`,
        requestId: `request-${session}-${turn}`,
        message: {
          id: `message-${session}-${turn}`,
          model: turn % 3 === 0 ? 'claude-opus-4-6' : 'claude-sonnet-4-6',
          usage: { input_tokens: 17, output_tokens: 3, cache_read_input_tokens: 5000 }
        }
      })
    )
    writeFileSync(join(projects, `${sessionId}.jsonl`), `${rows.join('\n')}\n`)
  }
}

/** A home folder with one short Claude session, so a scan has exact totals to find. */
function writeSmokeHome({ backendUserData, isolatedCwd, recordOrder }) {
  const home = join(backendUserData, 'home')
  const projects = join(home, '.claude', 'projects', 'smoke-project')
  mkdirSync(projects, { recursive: true })
  writeFileSync(
    join(projects, 'smoke.jsonl'),
    `${JSON.stringify({
      type: 'assistant',
      sessionId: 'smoke',
      timestamp: '2026-01-01T12:00:00.000Z',
      cwd: isolatedCwd,
      requestId: 'request',
      message: {
        id: 'message',
        model: 'claude-sonnet-4-6',
        usage: { input_tokens: 17, output_tokens: 3 }
      }
    })}\n`
  )
  if (recordOrder) {
    writeRecordedCodexSession(join(home, '.codex', 'sessions'))
  }
  return { home, projects }
}

const hasSmokeTotals = (summary) =>
  summary?.sessions === 1 &&
  summary.turns === 1 &&
  summary.inputTokens === 17 &&
  summary.outputTokens === 3

/** What the backend asks its host for while it scans. */
const HOST_REPLIES = new Map([
  ['usage.catalog', { repoIds: [], worktreesByRepo: [] }],
  ['usage.claudeProfileDirs', []],
  ['usage.telemetry.enabled', false]
])

/** Talks the started backend through the check: turn usage on, scan, compare totals, then the recorded calls. */
function createUsageConversation({ child, projects, recordOrder, succeed, fail }) {
  let stage = 'bootstrap'
  const remaining = recordOrder ? [...RECORDED_USAGE_CALLS] : []

  const send = (data) => {
    if (data.method) {
      stage = data.method
    }
    child.send({ __orcaBackendIpc: 'port-msg', portId: 1, data })
  }

  const sendNextRecorded = () => {
    const call = remaining.shift()
    if (call) {
      send({ id: 'recorded', ...call })
    } else {
      succeed()
    }
  }

  const receiveStartup = (data) => {
    if (data?.type === 'ready') {
      send({ id: 'enable', method: 'claudeUsage:setEnabled', params: { enabled: true } })
    } else if (data?.type === 'failed') {
      fail('reported failed startup')
    }
  }

  const answerHostRequest = ({ id, method }) => {
    if (HOST_REPLIES.has(method)) {
      send({ id, ok: true, result: HOST_REPLIES.get(method), _meta: { runtimeId: 'smoke' } })
    } else {
      fail(`unexpected host request ${method}`)
    }
  }

  const receiveReply = ({ id, ok, result, error }) => {
    send({ ack: id })
    if (!ok) {
      fail(`${stage} failed: ${error?.message ?? 'unknown error'}`)
    } else if (id === 'enable') {
      send({ id: 'scan', method: 'claudeUsage:refresh', params: { force: true } })
    } else if (stage.endsWith(':refresh') && !isCompletedScan(result)) {
      // A failed scan still answers ok.
      fail(`${stage} did not complete: ${result?.lastScanError ?? 'missing completion time'}`)
    } else if (id === 'scan') {
      send({
        id: 'snapshot',
        method: 'claudeUsage:getSnapshot',
        params: { scope: 'all', range: 'all' }
      })
    } else if (id === 'snapshot') {
      if (!hasSmokeTotals(result?.summary)) {
        fail('unexpected usage totals')
        return
      }
      if (recordOrder) {
        writeRecordedClaudeHistory(projects)
      }
      sendNextRecorded()
    } else if (id === 'recorded') {
      sendNextRecorded()
    }
  }

  return {
    stage: () => stage,
    receive(raw) {
      if (!raw || typeof raw !== 'object') {
        return
      }
      const { data } = raw
      if (raw.__orcaBackendIpc === 'child') {
        receiveStartup(data)
      } else if (raw.__orcaBackendIpc === 'port-msg' && raw.portId === 1 && data?.id) {
        if (data.method) {
          answerHostRequest(data)
        } else {
          receiveReply(data)
        }
      }
    }
  }
}

export async function smokeUsageBackend({
  buildBinPath,
  isolatedCwd,
  cliVersion,
  recordOrder,
  orderEnv,
  probeTimeoutMs,
  waitForChildExit
}) {
  const backendUserData = join(isolatedCwd, 'backend-user-data')
  mkdirSync(backendUserData, { recursive: true })
  const { home, projects } = writeSmokeHome({ backendUserData, isolatedCwd, recordOrder })
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR'].includes(key.toUpperCase())) {
      delete env[key]
    }
  }
  await new Promise((resolveBackend, rejectBackend) => {
    const child = spawn(buildBinPath, ['--orca-internal-child', 'backend-entry'], {
      cwd: isolatedCwd,
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: {
        ...env,
        HOME: home,
        USERPROFILE: home,
        ...orderEnv
      }
    })
    let stderr = ''
    let settled = false
    const settle = (signal, error) => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      void waitForChildExit(child, signal).then(() => {
        if (error) {
          rejectBackend(error)
        } else {
          resolveBackend()
        }
      }, rejectBackend)
    }
    const conversation = createUsageConversation({
      child,
      projects,
      recordOrder,
      succeed: () => settle('SIGTERM'),
      fail: (reason) => settle('SIGKILL', new Error(`backend-entry ${reason}. stderr=${stderr}`))
    })
    const timer = setTimeout(() => {
      settle(
        'SIGKILL',
        new Error(
          `backend-entry IPC smoke timed out during ${conversation.stage()}. stderr=${stderr}`
        )
      )
    }, probeTimeoutMs)
    child.on('error', (error) => {
      settle('SIGKILL', new Error(`backend-entry child error: ${error.message}`))
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
    })
    child.on('message', (raw) => {
      if (!settled) {
        conversation.receive(raw)
      }
    })
    child.once('exit', (code) => {
      settle('SIGKILL', new Error(`backend-entry exited early (code=${code}). stderr=${stderr}`))
    })
    child.send({
      __orcaBackendIpc: 'parent',
      portIds: [1],
      data: {
        type: 'bootstrap',
        config: {
          protocol: 1,
          requiredCapabilities: ['usage'],
          services: ['usage'],
          build: cliVersion,
          paths: {
            userData: backendUserData
          },
          appPath: isolatedCwd,
          isPackaged: false
        }
      }
    })
  })
}
