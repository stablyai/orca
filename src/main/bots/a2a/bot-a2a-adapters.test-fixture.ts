import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { StructuredAgentSessionRuntimeDeps } from '../../runtime/agent-session/installation/structured-agent-session-runtime-contract'
import { ensureTestStructuredAgentSessionHost } from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { stopStructuredAgentSessionRuntime } from '../../runtime/agent-session/installation/structured-agent-session-runtime'

export async function botA2aAdapterFixture(
  overrides: (directory: string) => Partial<StructuredAgentSessionRuntimeDeps>
) {
  const directory = await mkdtemp(join(tmpdir(), 'orca-a2a-adapters-'))
  const command = join(directory, 'fixture-claude')
  const frames = join(directory, 'claude-frames.jsonl')
  await writeFile(
    command,
    `#!${process.execPath}
const { createInterface } = require('node:readline');
const { randomUUID } = require('node:crypto');
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
const args = process.argv;
const option = (key) => args.find((arg) => arg.startsWith(key + '='))?.slice(key.length + 1) || (args.includes(key) && args[args.indexOf(key) + 1]);
const session = option('--session-id') || option('--resume');
createInterface({ input: process.stdin }).on('line', (line) => {
  const frame = JSON.parse(line);
  require('node:fs').appendFileSync(${JSON.stringify(frames)}, JSON.stringify({args, frame}) + '\\n');
  if (frame.type === 'control_request') {
    send({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: { commands: [], models: [], capabilities: ['msg_lifecycle_v1'] } } });
    if (frame.request.subtype === 'initialize') send({ type: 'system', subtype: 'init', session_id: session, uuid: randomUUID(), model: 'claude-sonnet-5' });
  } else if (frame.type === 'user') {
    send({ ...frame, session_id: session });
    send({ type: 'assistant', session_id: session, uuid: randomUUID(), parent_tool_use_id: null, message: { id: randomUUID(), role: 'assistant', type: 'message', model: 'claude-sonnet-5', content: [{ type: 'text', text: 'Healthy Claude reply' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    send({ type: 'result', subtype: 'success', session_id: session, uuid: randomUUID(), is_error: false, result: 'Healthy Claude reply', duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, modelUsage: {}, permission_denials: [] });
  }
});
`,
    { mode: 0o700 }
  )
  const logs = { warn: vi.fn(), error: vi.fn() }
  const host = await ensureTestStructuredAgentSessionHost({
    stateDirectory: directory,
    hostId: 'local',
    teammateHomeBots: () => [],
    claimKeyId: 'key-1',
    logger: logs,
    resolveWorkspacePath: async () => directory,
    resolveClaudeCommand: () => ({ command, prefixArgs: [] }),
    resolveLaunchArgs: () => [],
    resolveClaudeAuthPolicy: () => ({ account: 'system' }),
    ...overrides(directory)
  })
  return {
    host,
    directory,
    claudeFrames: async () =>
      (await readFile(frames, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    dispose: async () => {
      await stopStructuredAgentSessionRuntime()
      await rm(directory, { recursive: true, force: true })
    }
  }
}
