// Guards STA-32279 (regression from #76762): ordinary trailing-UUID user frames must stay on the
// suffix fast path without walking top-level JSON members, and anonymous user frames must validate
// in one pass without falling back to a full JSON.parse.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as SessionJsonObject from '../../ai-vault/parsing/session-json-object'

vi.mock('../../ai-vault/parsing/session-json-object', async (original) => {
  const actual = await original<typeof SessionJsonObject>()
  return {
    ...actual,
    parseJsonObject: vi.fn(actual.parseJsonObject),
    readJsonObjectMembers: vi.fn(actual.readJsonObjectMembers)
  }
})

import { parseJsonObject, readJsonObjectMembers } from '../../ai-vault/parsing/session-json-object'
import { RelayedProviderConsumption } from '../../provider-relay/relayed-provider-consumption'
import { claudeRelaySdkRecordTaking } from './claude-relay-sdk-record-taking'

describe('Claude relay user frame fast path', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('skips full-frame member walks and full JSON.parse on ordinary trailing-UUID user frames', () => {
    const parseSpy = vi.spyOn(JSON, 'parse')
    const consumption = new RelayedProviderConsumption(() => {})
    const taking = claudeRelaySdkRecordTaking(consumption.taking)
    const frames = [
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', content: 'x'.repeat(200_000) }] },
        session_id: 's1',
        uuid: 'u-trailing'
      }),
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: 'prompt' },
        session_id: 's1',
        parent_tool_use_id: null,
        uuid: 'u-cli-prompt',
        timestamp: '2026-09-28T12:51:16.373Z',
        isReplay: true
      }),
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] },
        parent_tool_use_id: null,
        session_id: 's1',
        uuid: 'u-cli-tool',
        timestamp: '2026-09-28T12:51:26.887Z',
        tool_use_result: { stdout: 'ok', stderr: '', interrupted: false }
      })
    ]
    frames.forEach((line, index) => {
      consumption.pushed(true, index + 1)
      taking.observe(`${line}\n`)
    })

    expect(readJsonObjectMembers).toHaveBeenCalledTimes(0)
    expect(parseJsonObject).toHaveBeenCalledTimes(0)
    // Only the three small UUID string tokens are parsed; never a whole frame object.
    expect(parseSpy).toHaveBeenCalledTimes(3)
    expect(parseSpy.mock.calls.every(([raw]) => raw.startsWith('"'))).toBe(true)

    taking.handled({ type: 'user', uuid: 'u-trailing' })
    taking.handled({ type: 'user', uuid: 'u-cli-prompt' })
    taking.handled({ type: 'user', uuid: 'u-cli-tool' })
    expect(consumption.upTo(frames.length)).toBe(frames.length)
  })

  it('validates anonymous and nested-UUID user frames without full-line JSON.parse', () => {
    const parseSpy = vi.spyOn(JSON, 'parse')
    const consumption = new RelayedProviderConsumption(() => {})
    const taking = claudeRelaySdkRecordTaking(consumption.taking)
    const frames = [
      '{"type":"user","message":{"data":,}}',
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'y'.repeat(200_000) } }),
      JSON.stringify({
        type: 'user',
        uuid: 'u-outer',
        tool_use_result: { uuid: 'u-inner', stdout: 'z'.repeat(200_000) }
      }),
      JSON.stringify({ type: 'user', uuid: 'u-inner' })
    ]
    frames.forEach((line, index) => {
      consumption.pushed(true, index + 1)
      taking.observe(`${line}\n`)
    })

    // Only the malformed anonymous, valid anonymous, and nested-UUID frames fall back to the walker;
    // the trailing-UUID final frame stays on the fast path, and no frame triggers a full JSON.parse.
    expect(readJsonObjectMembers).toHaveBeenCalledTimes(3)
    expect(parseJsonObject).toHaveBeenCalledTimes(0)
    expect(parseSpy.mock.calls.every(([raw]) => raw.startsWith('"'))).toBe(true)

    taking.handled({ type: 'user' })
    expect(consumption.upTo(frames.length)).toBe(2)
    taking.handled({ type: 'user', uuid: 'u-outer' })
    expect(consumption.upTo(frames.length)).toBe(3)
    taking.handled({ type: 'user', uuid: 'u-inner' })
    expect(consumption.upTo(frames.length)).toBe(4)
  })
})
