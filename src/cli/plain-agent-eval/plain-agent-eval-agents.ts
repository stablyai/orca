// How each agent CLI is started for one job, and how its event stream is read.
import type { EvalAgent } from '../bot-automation-eval/bot-automation-eval-host'
import type { EvalRun } from './plain-agent-eval-run'

export function agentArgs(agent: EvalAgent, prompt: string, model: string | undefined): string[] {
  // Hooks and servers of this computer reach real services; each is turned off by the agent's own
  // switch for this run only, the same for every checkout.
  switch (agent) {
    case 'claude':
      return [
        ...(model ? ['--model', model] : []),
        '-p',
        prompt,
        '--output-format',
        'stream-json',
        '--verbose',
        '--permission-mode',
        'bypassPermissions',
        '--settings',
        '{"disableAllHooks":true}',
        '--strict-mcp-config',
        // These reach the real sessions, worktrees and schedules of this computer.
        '--disallowedTools',
        'SendMessage,ListAgents,EnterWorktree,ExitWorktree,CronCreate,CronDelete,CronList,ScheduleWakeup,PushNotification,RemoteTrigger,Artifact,WebFetch,WebSearch'
      ]
    case 'codex':
      return [
        'exec',
        '--json',
        '--ephemeral',
        ...(model ? ['-m', model] : []),
        '--skip-git-repo-check',
        '--dangerously-bypass-approvals-and-sandbox',
        '--disable',
        'hooks',
        '--disable',
        'plugins',
        '--disable',
        'browser_use',
        '--disable',
        'browser_use_external',
        '--disable',
        'computer_use',
        '--web-search',
        'disabled',
        '--no-read-memories',
        '-c',
        'mcp_servers={}',
        prompt
      ]
    case 'antigravity':
      return [
        '-p',
        prompt,
        ...(model ? ['--model', model] : []),
        '--no-server',
        '--dangerously-skip-permissions',
        '--output-format',
        'stream-json'
      ]
  }
}

type Parsed = Pick<
  EvalRun,
  'reply' | 'shell' | 'steps' | 'toolCalls' | 'inputTokens' | 'outputTokens'
> & {
  costUsd?: number
}
// oxlint-disable-next-line typescript/no-explicit-any -- each agent CLI prints its own untyped event shape
export type JsonRecord = any

export function jsonEvents(stdout: string): JsonRecord[] {
  return stdout.split('\n').flatMap((line) => {
    try {
      const value: JsonRecord = JSON.parse(line)
      return value && typeof value === 'object' ? [value] : []
    } catch {
      return []
    }
  })
}

const clip = (value: unknown, size = 1500): string => {
  const shown = typeof value === 'string' ? value : JSON.stringify(value)
  return shown && shown.length > size ? `${shown.slice(0, size)} …[${shown.length}]` : (shown ?? '')
}

export function parseRun(agent: EvalAgent, stdout: string): Parsed {
  const all = jsonEvents(stdout)
  const out: Parsed = {
    reply: '',
    shell: [],
    steps: [],
    toolCalls: 0,
    inputTokens: 0,
    outputTokens: 0
  }
  const call = (name: string, command: string | null, detail: unknown) => {
    out.toolCalls += 1
    if (command) {
      out.shell.push(command)
    }
    out.steps.push(`[${name}] ${command ?? clip(detail, 400)}`)
  }
  if (agent === 'claude') {
    for (const event of all) {
      for (const block of Array.isArray(event.message?.content) ? event.message.content : []) {
        if (event.type === 'assistant' && block.type === 'tool_use') {
          call(block.name, block.name === 'Bash' ? String(block.input?.command) : null, block.input)
        } else if (event.type === 'assistant' && block.type === 'text') {
          out.steps.push(`(says) ${clip(block.text)}`)
        } else if (block.type === 'tool_result') {
          const body = Array.isArray(block.content)
            ? block.content.map((part: JsonRecord) => part.text ?? '').join('')
            : block.content
          out.steps.push(`   -> ${clip(body)}`)
        }
      }
    }
    const result = all.findLast((event) => event.type === 'result')
    const usage = result?.usage ?? {}
    out.reply = String(result?.result ?? '')
    out.inputTokens =
      (usage.input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0)
    out.outputTokens = usage.output_tokens ?? 0
    out.costUsd = result?.total_cost_usd
  } else if (agent === 'codex') {
    for (const event of all) {
      const item = event.type === 'item.completed' ? event.item : null
      if (item?.type === 'command_execution') {
        call('shell', String(item.command), null)
        out.steps.push(`   -> ${clip(item.aggregated_output)}`)
      } else if (item?.type === 'agent_message') {
        out.reply = String(item.text)
        out.steps.push(`(says) ${clip(item.text)}`)
      } else if (item && !['reasoning', 'todo_list', 'tool_call'].includes(item.type)) {
        call(item.type, null, item)
      }
      if (event.type === 'turn.completed') {
        out.inputTokens += event.usage?.input_tokens ?? 0
        out.outputTokens += event.usage?.output_tokens ?? 0
      }
    }
  } else {
    for (const event of all) {
      const step = event.step_update
      if (step?.step_type === 'tool' && step.state === 'DONE') {
        const input = step.tool_info?.parameters ?? {}
        call(
          step.tool_name,
          typeof input.CommandLine === 'string' ? input.CommandLine : null,
          input
        )
        out.steps.push(`   -> ${clip(step.tool_info?.output ?? '')}`)
      }
      if (event.event === 'result') {
        const usage = event.result?.usage ?? {}
        out.reply = String(event.result?.response ?? '')
        out.inputTokens = (usage.input_tokens ?? 0) + (usage.cache_read_tokens ?? 0)
        out.outputTokens = usage.output_tokens ?? 0
        out.steps.push(`(says) ${clip(out.reply)}`)
      }
    }
  }
  return out
}
