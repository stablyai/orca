import { describe, expect, it } from 'vitest'
import { ARKLOOP_ACP_DIALECT } from '../acp/acp-dialects/arkloop-dialect'
import { acpRelayWorkMarkers } from '../acp/process/acp-relay-work-markers'
import { acpLaunchSpecFor } from '../agent-acp/acp-launch-registry'
import { ARKLOOP_LAUNCH_SPEC, arkLoopInstallDirectories } from './arkloop-acp-launch-spec'

describe('ARKLOOP_LAUNCH_SPEC & ARKLOOP_ACP_DIALECT', () => {
  it('registers arkloop launch spec with ACP stdio args, resume parsing, and cross-platform install dirs', () => {
    expect(acpLaunchSpecFor('arkloop')).toBe(ARKLOOP_LAUNCH_SPEC)
    expect(ARKLOOP_LAUNCH_SPEC.command).toBe('arkloop')
    expect(ARKLOOP_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] })).toEqual(['acp'])
    expect(ARKLOOP_LAUNCH_SPEC.args({ fullAccess: true, pluginDirs: [] })).toEqual(['acp'])
    expect(ARKLOOP_LAUNCH_SPEC.loginCommand).toEqual(['arkloop', 'login'])
    expect(ARKLOOP_LAUNCH_SPEC.sessionHistory?.parseResumeArgs(['resume', 'sesn-42'])).toEqual({
      target: 'sesn-42'
    })
    expect(ARKLOOP_LAUNCH_SPEC.sessionHistory?.parseResumeArgs(['--resume', 'sesn-99'])).toEqual({
      target: 'sesn-99'
    })
    expect(arkLoopInstallDirectories('/Users/demo', 'darwin')).toEqual([
      '/Users/demo/.local/bin',
      '/usr/local/bin'
    ])
    expect(arkLoopInstallDirectories('C:\\Users\\demo', 'win32')).toEqual([
      'C:\\Users\\demo\\.local\\bin'
    ])
  })

  it('maps ArkLoop background task, child session, and agent turn wire notifications', () => {
    const bg = ARKLOOP_ACP_DIALECT.notification?.(
      '_ark-loop/session/background_task',
      { taskId: 'bg-1', toolCallId: 'call-1', description: 'npm test', state: 'running' },
      100
    )
    expect(bg).toEqual({
      disposition: 'map',
      backgroundTasks: [
        {
          taskId: 'bg-1',
          state: 'working',
          kind: 'command',
          parentToolUseId: 'call-1',
          label: 'npm test'
        }
      ]
    })

    const childUsage = ARKLOOP_ACP_DIALECT.notification?.(
      '_ark-loop/session/child_update',
      { type: 'usage', rootSessionId: 'root-1', childSessionId: 'sthr-7', tokens: 1234 },
      101
    )
    expect(childUsage).toEqual({
      disposition: 'map',
      child: { rootSessionId: 'root-1', agentId: 'sthr-7', tokens: 1234 }
    })

    const turnEnd = ARKLOOP_ACP_DIALECT.notification?.(
      '_ark-loop/session/agent_turn',
      { type: 'ended', turnId: 'sevt-9', stopReason: 'end_turn' },
      102
    )
    expect(turnEnd).toEqual({
      disposition: 'map',
      turn: 'sevt-9',
      end: { stopReason: 'end_turn' }
    })

    expect(ARKLOOP_ACP_DIALECT.toolCallAgentId?.('root-1', 'sthr-7:tc-2')).toBe('sthr-7')
    expect(
      ARKLOOP_ACP_DIALECT.toolName?.({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tc-1',
        name: 'edit'
      })
    ).toBe('Edit')
    expect(
      ARKLOOP_ACP_DIALECT.toolName?.({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tc-2',
        name: 'write'
      })
    ).toBe('Write')
    expect(
      ARKLOOP_ACP_DIALECT.diffRepeatsCall?.(
        {
          kind: 'tool-call',
          callId: 'tc-1',
          name: 'Edit',
          input: { file_path: 'a.ts', old_string: 'old', new_string: 'new' },
          state: 'completed'
        },
        1
      )
    ).toBe(true)
    expect(
      ARKLOOP_ACP_DIALECT.diffRepeatsCall?.(
        {
          kind: 'tool-call',
          callId: 'tc-2',
          name: 'Write',
          input: { file_path: 'a.ts', content: 'new' },
          state: 'completed'
        },
        1
      )
    ).toBe(false)
    expect(
      ARKLOOP_ACP_DIALECT.diffRepeatsCall?.(
        {
          kind: 'tool-call',
          callId: 'tc-3',
          name: 'Edit',
          input: { file_path: 'a.ts', old_string: 'old', new_string: 'new', replace_all: true },
          state: 'completed'
        },
        1
      )
    ).toBe(false)

    const { markers } = acpRelayWorkMarkers('arkloop')
    expect(markers.some((m) => m.name === '_ark-loop/session/child_update')).toBe(true)
    expect(markers.some((m) => m.name === '_ark-loop/session/background_task')).toBe(true)
    expect(markers.some((m) => m.name === '_ark-loop/session/agent_turn')).toBe(true)
  })
})
