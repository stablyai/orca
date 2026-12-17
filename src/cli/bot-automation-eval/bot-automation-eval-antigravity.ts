// Drives `agy acp` for Antigravity bot eval turns using the same systemPrompt.append path Orca uses.
import { spawnNativeProcess } from '@orca/process-host/native-process-spawn'

export type AntigravityTurnResult = {
  reply: string
  shell: string[]
  tools: string[]
  steps: string[]
  error?: string
  timedOut?: true
}

export type AntigravityEvalSession = {
  prompt: (message: string, timeoutMs: number) => Promise<AntigravityTurnResult>
  close: () => void
}

type JsonRpcMessage = {
  id?: number
  method?: string
  params?: Record<string, unknown>
  result?: Record<string, unknown>
  error?: { message?: string }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function asJsonRpcMessage(value: unknown): JsonRpcMessage | undefined {
  const obj = asRecord(value)
  if (!obj) {
    return undefined
  }
  const errorObj = asRecord(obj.error)
  return {
    ...(typeof obj.id === 'number' ? { id: obj.id } : {}),
    ...(typeof obj.method === 'string' ? { method: obj.method } : {}),
    ...(asRecord(obj.params) ? { params: asRecord(obj.params) } : {}),
    ...(asRecord(obj.result) ? { result: asRecord(obj.result) } : {}),
    ...(errorObj
      ? { error: typeof errorObj.message === 'string' ? { message: errorObj.message } : {} }
      : {})
  }
}

export async function openAntigravityEvalSession(input: {
  cwd: string
  env: Record<string, string>
  preamble: string
  model?: string
  timeoutMs: number
}): Promise<AntigravityEvalSession> {
  const proc = spawnNativeProcess('agy', ['acp', '--stdio', '--dangerously-skip-permissions'], {
    cwd: input.cwd,
    env: input.env,
    stdio: ['pipe', 'pipe', 'pipe']
  })
  let nextId = 1
  let buf = ''
  let stderr = ''
  let closed = false
  let fatalError: Error | null = null
  const pending = new Map<
    number,
    { resolve: (value: Record<string, unknown>) => void; reject: (err: Error) => void }
  >()
  let turnCollector: {
    textAfterLastTool: string
    lastNonEmptyText: string
    seenTools: Set<string>
    shell: string[]
    tools: string[]
    steps: string[]
  } | null = null

  const failAll = (err: Error) => {
    closed = true
    fatalError ??= err
    turnCollector = null
    for (const entry of pending.values()) {
      entry.reject(err)
    }
    pending.clear()
  }

  const close = () => {
    failAll(new Error(`agy acp closed${stderr ? `: ${stderr.slice(-300)}` : ''}`))
    try {
      proc.kill('SIGTERM')
    } catch {
      // Child already exited or never spawned.
    }
  }

  const writeMsg = (payload: Record<string, unknown>) => {
    if (!closed && proc.stdin?.writable) {
      proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...payload })}\n`)
    }
  }

  const request = (method: string, params: Record<string, unknown>, timeoutMs: number) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      if (closed) {
        reject(fatalError ?? new Error(`agy acp exited early: ${stderr.slice(-300)}`))
        return
      }
      const id = nextId++
      const timer = setTimeout(() => {
        pending.delete(id)
        const err = new Error(`agy acp ${method} timed out`)
        close()
        reject(err)
      }, timeoutMs)
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        }
      })
      writeMsg({ id, method, params })
    })

  const handleMessage = (msg: JsonRpcMessage) => {
    if (msg.id !== undefined && msg.method === 'session/request_permission') {
      const rawOptions = Array.isArray(msg.params?.options) ? msg.params.options : []
      const firstOption = asRecord(rawOptions[0])
      const chosen = typeof firstOption?.optionId === 'string' ? firstOption.optionId : 'allow'
      writeMsg({ id: msg.id, result: { outcome: { outcome: 'selected', optionId: chosen } } })
      return
    }
    if (msg.method === 'session/update' && turnCollector) {
      const update = asRecord(msg.params?.update)
      if (!update) {
        return
      }
      if (update.sessionUpdate === 'agent_message_chunk') {
        const content = asRecord(update.content)
        if (content?.type === 'text' && typeof content.text === 'string') {
          turnCollector.textAfterLastTool += content.text
          if (turnCollector.textAfterLastTool.trim()) {
            turnCollector.lastNonEmptyText = turnCollector.textAfterLastTool
          }
        }
      } else if (update.sessionUpdate === 'tool_call') {
        const callId = String(update.toolCallId ?? `${turnCollector.tools.length}`)
        if (!turnCollector.seenTools.has(callId)) {
          turnCollector.seenTools.add(callId)
          turnCollector.textAfterLastTool = ''
          const rawInput = asRecord(update.rawInput) ?? {}
          const cmd =
            typeof rawInput.CommandLine === 'string'
              ? rawInput.CommandLine
              : typeof rawInput.command === 'string'
                ? rawInput.command
                : null
          const kind = String(update.kind ?? '')
          if (cmd && (kind === 'execute' || !kind)) {
            turnCollector.shell.push(cmd)
            turnCollector.tools.push('shell')
            turnCollector.steps.push(`  [shell] ${cmd}`)
          } else {
            const name = kind || String(update.title ?? 'tool')
            turnCollector.tools.push(name)
            turnCollector.steps.push(`  [${name}] ${JSON.stringify(rawInput).slice(0, 300)}`)
          }
        }
      }
      return
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const entry = pending.get(msg.id)!
      pending.delete(msg.id)
      if (msg.error) {
        entry.reject(new Error(msg.error.message ?? 'ACP error'))
      } else {
        entry.resolve(msg.result ?? {})
      }
    }
  }

  proc.stdout?.setEncoding('utf8')
  proc.stdout?.on('data', (chunk: string) => {
    buf += chunk
    let nl = buf.indexOf('\n')
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (line) {
        try {
          const parsed = asJsonRpcMessage(JSON.parse(line))
          if (parsed) {
            handleMessage(parsed)
          }
        } catch {
          // Ignore non-JSON log lines.
        }
      }
      nl = buf.indexOf('\n')
    }
  })

  proc.stderr?.setEncoding('utf8')
  proc.stderr?.on('data', (chunk: string) => {
    stderr += chunk
  })

  proc.on('error', (err) => {
    failAll(new Error(`agy acp process error: ${err.message}`))
  })

  proc.stdin?.on('error', (err) => {
    if (!closed) {
      failAll(new Error(`agy acp stdin error: ${err.message}`))
    }
  })

  proc.stdout?.on('error', (err) => {
    if (!closed) {
      failAll(new Error(`agy acp stdout error: ${err.message}`))
    }
  })

  proc.stderr?.on('error', (err) => {
    if (!closed) {
      failAll(new Error(`agy acp stderr error: ${err.message}`))
    }
  })

  proc.on('close', () => {
    failAll(new Error(`agy acp exited: ${stderr.slice(-300)}`))
  })

  try {
    await request(
      'initialize',
      { protocolVersion: 1, clientCapabilities: {} },
      Math.min(30_000, input.timeoutMs)
    )
    const opened = await request(
      'session/new',
      {
        cwd: input.cwd,
        mcpServers: [],
        _meta: { antigravity: { systemPrompt: { append: input.preamble } } }
      },
      Math.min(30_000, input.timeoutMs)
    )
    const sessionId = String(opened.sessionId ?? '')
    if (!sessionId) {
      throw new Error('agy acp session/new returned no sessionId')
    }
    if (input.model) {
      await request(
        'session/set_model',
        { sessionId, modelId: input.model },
        Math.min(30_000, input.timeoutMs)
      )
    }

    return {
      prompt: async (message, timeoutMs) => {
        const shell: string[] = []
        const tools: string[] = []
        const steps: string[] = []
        const collector = {
          textAfterLastTool: '',
          lastNonEmptyText: '',
          seenTools: new Set<string>(),
          shell,
          tools,
          steps
        }
        turnCollector = collector
        try {
          await request(
            'session/prompt',
            { sessionId, prompt: [{ type: 'text', text: message }] },
            timeoutMs
          )
          return {
            reply: collector.textAfterLastTool.trim()
              ? collector.textAfterLastTool
              : collector.lastNonEmptyText,
            shell: collector.shell,
            tools: collector.tools,
            steps: collector.steps
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          return {
            reply: collector.textAfterLastTool.trim()
              ? collector.textAfterLastTool
              : collector.lastNonEmptyText,
            shell: collector.shell,
            tools: collector.tools,
            steps: collector.steps,
            error: msg,
            ...(msg.includes('timed out') ? { timedOut: true as const } : {})
          }
        } finally {
          turnCollector = null
        }
      },
      close
    }
  } catch (err) {
    close()
    throw err
  }
}
