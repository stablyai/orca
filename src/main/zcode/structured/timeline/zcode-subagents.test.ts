import { describe, expect, it } from 'vitest'
import { ZcodeSubagentTracker } from './zcode-subagents'

function createTrackedChild() {
  const tracker = new ZcodeSubagentTracker('root-sess', () => {})
  tracker.hydrateRoster(
    {
      running: [
        {
          childSessionId: 'child-1',
          agentId: 'agent-1',
          toolCallId: 'parent-call-1',
          subagentType: 'explore',
          title: 'Inspect files',
          status: 'running'
        }
      ]
    },
    1000
  )
  return tracker
}

describe('ZcodeSubagentTracker.projectChildMessages', () => {
  it('projects tools that complete after preamble text in the same assistant message', () => {
    const tracker = createTrackedChild()

    const first = tracker.projectChildMessages('child-1', {
      messages: [
        {
          info: { id: 'msg-1', role: 'assistant' },
          parts: [
            { type: 'text', text: 'Checking package.json' },
            {
              type: 'tool',
              callID: 'call-1',
              tool: 'read',
              state: { status: 'running', input: { file_path: 'package.json' } }
            }
          ]
        }
      ]
    })

    expect(first.map((event) => (event.type === 'item.close' ? event.item : event.type))).toEqual([
      'subagent-msg:child-1:msg-1'
    ])

    const second = tracker.projectChildMessages('child-1', {
      messages: [
        {
          info: { id: 'msg-1', role: 'assistant' },
          parts: [
            { type: 'text', text: 'Checking package.json' },
            {
              type: 'tool',
              callID: 'call-1',
              tool: 'read',
              state: {
                status: 'completed',
                input: { file_path: 'package.json' },
                output: '{"name":"orca"}'
              }
            }
          ]
        }
      ]
    })

    expect(second.map((event) => (event.type === 'item.close' ? event.item : event.type))).toEqual([
      'subagent-tool:child-1:call-1'
    ])

    const third = tracker.projectChildMessages('child-1', {
      messages: [
        {
          info: { id: 'msg-1', role: 'assistant' },
          parts: [
            { type: 'text', text: 'Checking package.json' },
            {
              type: 'tool',
              callID: 'call-1',
              tool: 'read',
              state: {
                status: 'completed',
                input: { file_path: 'package.json' },
                output: '{"name":"orca"}'
              }
            }
          ]
        }
      ]
    })

    expect(third).toEqual([])
  })

  it('deduplicates tool-only and reasoning-only assistant messages across refreshes', () => {
    const tracker = createTrackedChild()
    const payload = {
      messages: [
        {
          info: { id: 'msg-tools', role: 'assistant' },
          parts: [
            { type: 'reasoning', text: 'Searching for entry point' },
            {
              type: 'tool',
              callID: 'call-grep',
              tool: 'grep',
              state: {
                status: 'completed',
                input: { pattern: 'ZcodeSubagentTracker' },
                output: 'src/main/zcode/structured/timeline/zcode-subagents.ts'
              }
            }
          ]
        }
      ]
    }

    const first = tracker.projectChildMessages('child-1', payload)
    expect(first.map((event) => (event.type === 'item.close' ? event.item : event.type))).toEqual([
      'subagent-tool:child-1:call-grep',
      'subagent-reasoning:child-1:msg-tools'
    ])

    const second = tracker.projectChildMessages('child-1', payload)
    expect(second).toEqual([])
  })
})
