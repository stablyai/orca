import { describe, expect, it } from 'vitest'
import { boundWorkerTranscriptMessages } from './worker-transcript-payload'

describe('worker transcript wire bounds', () => {
  it('clips oversized blocks and omits local image paths', () => {
    const result = boundWorkerTranscriptMessages([
      {
        id: 'message-1',
        role: 'assistant',
        timestamp: null,
        source: 'transcript',
        blocks: [
          { type: 'text', text: 'x'.repeat(5_000) },
          { type: 'image-ref', path: 'C:\\Users\\worker\\secret.png', alt: 'screenshot' }
        ]
      }
    ])

    expect(result.messages[0]?.blocks[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('… (truncated)')
    })
    expect(result.messages[0]?.blocks[1]).toEqual({
      type: 'image-ref',
      alt: 'screenshot'
    })
    expect(JSON.stringify(result)).not.toContain('C:\\\\Users')
    expect(result.limited).toBe(true)
    expect(result.warnings).toContain('Local image paths were omitted from transcript output.')
  })

  // Retain transport bounds even at today's producer cap: mixed-version peers can emit larger groups.
  it('caps and redacts a spawn group the way every other collection is capped', () => {
    const result = boundWorkerTranscriptMessages([
      {
        id: 'message-roster',
        role: 'system',
        timestamp: null,
        source: 'transcript',
        blocks: [
          {
            type: 'subagent-group',
            groupId: 'thread-1:turn-1',
            agents: Array.from({ length: 80 }, (_unused, index) => ({
              id: `child-${index}`,
              label: index === 0 ? `dcap_${'A'.repeat(24)}` : 'read',
              state: 'working' as const
            }))
          }
        ]
      }
    ])

    const block = result.messages[0]?.blocks[0]
    expect(block?.type).toBe('subagent-group')
    expect(block?.type === 'subagent-group' ? block.agents : []).toHaveLength(64)
    expect(JSON.stringify(result.messages)).not.toContain('dcap_')
    expect(result.limited).toBe(true)
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        'Some subagents were omitted from oversized spawn groups.',
        'Dispatch capability tokens were redacted from transcript output.'
      ])
    )
  })

  it('keeps two roster ids sharing a 512-char prefix distinct', () => {
    // Digest roster keys so equal prefixes cannot merge distinct children.
    const head = 'a'.repeat(512)
    const result = boundWorkerTranscriptMessages([
      {
        id: 'message-1',
        role: 'assistant',
        timestamp: null,
        source: 'transcript',
        blocks: [
          {
            type: 'subagent-group',
            groupId: 'g',
            agents: [
              { id: `${head}-one`, label: 'Audit', state: 'working' },
              { id: `${head}-two`, label: 'Audit', state: 'working' }
            ]
          }
        ]
      }
    ])

    const block = result.messages[0]?.blocks[0]
    if (block?.type !== 'subagent-group') {
      throw new Error('expected a subagent-group block')
    }
    expect(block.agents[0]?.id).not.toBe(block.agents[1]?.id)
    expect(block.agents[0]?.id).toHaveLength(512)
  })

  it('keeps fallback identifiers stable without exposing the transcript path', () => {
    const transcriptPath = 'C:\\Users\\worker\\.codex\\session.jsonl'
    const message = {
      id: `${transcriptPath}:0000000000000042`,
      turnId: `${transcriptPath}:0000000000000001`,
      parentId: `${transcriptPath}:0000000000000041`,
      role: 'assistant' as const,
      timestamp: null,
      source: 'transcript' as const,
      blocks: [{ type: 'image-ref' as const, url: `file:///${transcriptPath}` }]
    }

    const first = boundWorkerTranscriptMessages([message], transcriptPath)
    const second = boundWorkerTranscriptMessages([message], transcriptPath)

    expect(first.messages).toEqual(second.messages)
    expect(first.messages[0]?.id).toMatch(/^worker-message-/)
    expect(first.messages[0]?.turnId).toMatch(/^worker-message-/)
    // The parent link stays joinable to the parent row's opaque id.
    const parent = boundWorkerTranscriptMessages(
      [{ ...message, id: message.parentId, parentId: undefined }],
      transcriptPath
    )
    expect(first.messages[0]?.parentId).toBe(parent.messages[0]?.id)
    expect(first.messages[0]?.blocks[0]).toEqual({ type: 'image-ref' })
    expect(JSON.stringify(first)).not.toContain('Users')
    expect(first.warnings).toEqual(
      expect.arrayContaining([
        'Transcript-backed message identifiers were made opaque.',
        'Local image paths were omitted from transcript output.'
      ])
    )
  })

  it('redacts dispatch capabilities from prose and tool payloads', () => {
    const capability = `dcap_${'A'.repeat(43)}`
    const fullObjective = `${'Keep all constraints intact. '.repeat(4)}Use --dispatch-capability ${capability}`
    const result = boundWorkerTranscriptMessages([
      {
        id: 'message-secret',
        role: 'assistant',
        timestamp: null,
        source: 'transcript',
        blocks: [
          {
            type: 'text',
            text: `Goal (continuing): ${fullObjective.slice(0, 95)}…`,
            providerFrame: {
              provider: 'pi',
              kind: 'custom:pi-goal-event',
              payload: {
                head: JSON.stringify({ kind: 'continuation', objective: fullObjective }),
                byteLength: 240,
                digest: 'test',
                truncated: false
              }
            }
          },
          {
            type: 'tool-call',
            name: 'exec_command',
            input: {
              cmd: `orca orchestration send --dispatch-capability ${capability}`,
              [capability]: 'secret key'
            }
          },
          { type: 'tool-result', output: `echoed ${capability}` },
          {
            type: 'text',
            text: 'claude · local-command-stdout',
            providerFrame: {
              provider: 'claude',
              kind: 'local-command-stdout',
              payload: {
                head: JSON.stringify({ stdout: `ok\n${capability}` }),
                byteLength: 80,
                digest: 'test',
                truncated: false
              }
            }
          }
        ]
      }
    ])

    expect(JSON.stringify(result)).not.toContain(capability)
    expect(JSON.stringify(result.messages)).toContain('[dispatch capability redacted]')
    expect(result.messages[0]?.blocks[0]).not.toHaveProperty('providerFrame')
    expect(result.messages[0]?.blocks[0]).toEqual(
      expect.objectContaining({
        type: 'text',
        text: expect.stringContaining('Use --dispatch-capability [dispatch capability redacted]')
      })
    )
    expect(result.messages[0]?.blocks[3]).toHaveProperty(
      'providerFrame.kind',
      'local-command-stdout'
    )
    expect(result.warnings).toContain(
      'Dispatch capability tokens were redacted from transcript output.'
    )
  })
})
