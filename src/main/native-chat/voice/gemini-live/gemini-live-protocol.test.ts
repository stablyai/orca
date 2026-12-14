import { describe, expect, it } from 'vitest'
import {
  buildGeminiLiveAudioInputMessage,
  buildGeminiLiveAudioStreamEndMessage,
  buildGeminiLiveSetupMessage,
  buildGeminiLiveToolResponseMessage,
  DELEGATE_TO_CHAT_AGENT_TOOL_NAME,
  parseGeminiLiveServerMessage
} from './gemini-live-protocol'
import { compactGeminiLiveHistory } from './gemini-live-context'
import { NATIVE_CHAT_VOICE_TRANSCRIPT_PRESENTATIONS } from '../../../../shared/native-chat/native-chat-voice-transcript'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'

describe('Gemini Live wire protocol builders and parsers', () => {
  it('builds a gemini-4-live setup payload with NON_BLOCKING delegation only and no shell tool', () => {
    const payload = buildGeminiLiveSetupMessage({
      agentLabel: 'Claude',
      voice: 'Kore',
      history: [
        { role: 'user', text: 'Check the build' },
        { role: 'assistant', text: 'All green.' }
      ]
    })
    const { setup } = payload
    expect(setup.model).toBe('models/gemini-4-live')
    expect(setup.inputAudioTranscription).toEqual({})
    expect(setup.outputAudioTranscription).toEqual({})
    const { tools } = setup
    expect(tools).toHaveLength(1)
    expect(tools[0].functionDeclarations).toHaveLength(1)
    expect(tools[0].functionDeclarations[0]).toMatchObject({
      name: DELEGATE_TO_CHAT_AGENT_TOOL_NAME,
      behavior: 'NON_BLOCKING'
    })
    const instruction = setup.systemInstruction.parts[0].text
    expect(instruction).toContain('Check the build')
    expect(instruction).toContain('All green.')
    expect(instruction).toContain('do not have direct shell')
  })

  it('encodes 16 kHz PCM realtime input, audioStreamEnd, and WHEN_IDLE tool responses', () => {
    expect(buildGeminiLiveAudioInputMessage('AAAA')).toEqual({
      realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: 'AAAA' } }
    })
    expect(buildGeminiLiveAudioStreamEndMessage()).toEqual({
      realtimeInput: { audioStreamEnd: true }
    })
    expect(
      buildGeminiLiveToolResponseMessage({
        id: 'tc-1',
        name: DELEGATE_TO_CHAT_AGENT_TOOL_NAME,
        response: { status: 'completed', summary: 'Done.' }
      })
    ).toEqual({
      toolResponse: {
        functionResponses: [
          {
            id: 'tc-1',
            name: DELEGATE_TO_CHAT_AGENT_TOOL_NAME,
            response: { status: 'completed', summary: 'Done.' },
            scheduling: 'WHEN_IDLE'
          }
        ]
      }
    })
  })

  it('parses server content, tool calls, cancellations, goAway, and ignores malformed payloads', () => {
    expect(parseGeminiLiveServerMessage({ setupComplete: {} })).toEqual({ kind: 'setup-complete' })
    expect(
      parseGeminiLiveServerMessage({
        serverContent: {
          modelTurn: {
            parts: [
              { inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'PCM1' } },
              { inlineData: { mimeType: 'text/plain', data: 'skip' } }
            ]
          },
          inputTranscription: { text: 'hello', finished: true },
          outputTranscription: { text: 'hi there', finished: false },
          interrupted: true,
          turnComplete: false
        }
      })
    ).toEqual({
      kind: 'server-content',
      audioChunks: ['PCM1'],
      inputTranscription: { text: 'hello', finished: true },
      outputTranscription: { text: 'hi there', finished: false },
      interrupted: true,
      turnComplete: false
    })
    expect(
      parseGeminiLiveServerMessage({
        toolCall: {
          functionCalls: [
            { id: 'c1', name: DELEGATE_TO_CHAT_AGENT_TOOL_NAME, args: { instruction: 'Run lint' } },
            { id: '', name: 'bad' }
          ]
        }
      })
    ).toEqual({
      kind: 'tool-call',
      functionCalls: [
        { id: 'c1', name: DELEGATE_TO_CHAT_AGENT_TOOL_NAME, args: { instruction: 'Run lint' } }
      ]
    })
    expect(parseGeminiLiveServerMessage({ toolCallCancellation: { ids: ['c1', 42, ''] } })).toEqual(
      { kind: 'tool-call-cancellation', ids: ['c1'] }
    )
    expect(parseGeminiLiveServerMessage({ goAway: { timeLeft: '10s' } })).toEqual({
      kind: 'go-away',
      timeLeft: '10s'
    })
    expect(parseGeminiLiveServerMessage(null)).toEqual({ kind: 'ignored' })
    expect(parseGeminiLiveServerMessage('bad')).toEqual({ kind: 'ignored' })
  })

  it('compacts recent root user, assistant, and voice transcript rows while skipping tool dumps', () => {
    const items: AgentJournalRenderItem[] = [
      {
        itemId: 'i1',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'First question' }] }
      },
      {
        itemId: 'i2',
        revision: 1,
        sequence: 2,
        observedAt: 2,
        body: { kind: 'status', text: 'Tool log noise' }
      },
      {
        itemId: 'i3',
        revision: 1,
        sequence: 3,
        observedAt: 3,
        body: {
          kind: 'status',
          text: 'Spoken follow-up',
          presentation: NATIVE_CHAT_VOICE_TRANSCRIPT_PRESENTATIONS.user
        }
      },
      {
        itemId: 'i4',
        revision: 1,
        sequence: 4,
        observedAt: 4,
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Concise answer' }]
        }
      }
    ]

    expect(compactGeminiLiveHistory(items)).toEqual([
      { role: 'user', text: 'First question' },
      { role: 'user', text: 'Spoken follow-up' },
      { role: 'assistant', text: 'Concise answer' }
    ])
  })
})
