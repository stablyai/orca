import { describe, expect, it } from 'vitest'
import { RelayedProviderConsumption } from '../../provider-relay/relayed-provider-consumption'
import { claudeRelaySdkRecordTaking } from './claude-relay-sdk-record-taking'

describe('Claude relay acks through the SDK', () => {
  it('covers only lines whose messages Orca handled, and the SDK-only lines before them', () => {
    const consumption = new RelayedProviderConsumption(() => {})
    const taking = claudeRelaySdkRecordTaking(consumption.taking)
    const lines = [
      JSON.stringify({ type: 'system', subtype: 'init', uuid: 'u1' }),
      JSON.stringify({ type: 'control_response', response: { request_id: 'r1' } }),
      JSON.stringify({
        type: 'assistant',
        message: { content: [{ text: '"uuid":"no"' }] },
        uuid: 'u2'
      }),
      JSON.stringify({ type: 'result', uuid: 'u3' })
    ]
    lines.forEach((line, index) => {
      consumption.pushed(true, index + 1)
      taking.observe(`${line}\n`)
    })
    // The SDK read every line, but Orca's reader is paused: nothing may be acked.
    expect(consumption.upTo(4)).toBe(0)
    // The control answer counts as soon as every line before it does.
    taking.handled({ type: 'system', uuid: 'u1' })
    expect(consumption.upTo(4)).toBe(2)
    taking.handled({ type: 'assistant', uuid: 'u2' })
    expect(consumption.upTo(4)).toBe(3)
    taking.handled({ type: 'result', uuid: 'u3' })
    expect(consumption.upTo(4)).toBe(4)
  })

  it("takes an idle chat's control answers once the relay counts them, so they cannot pause its output", async () => {
    const consumption = new RelayedProviderConsumption(() => {})
    const taking = claudeRelaySdkRecordTaking(consumption.taking)
    for (let seq = 1; seq <= 3; seq += 1) {
      consumption.pushed(true, seq)
      taking.observe(`{"type":"control_response","response":{"request_id":"r${seq}"}}\n`)
    }
    await Promise.resolve()
    expect(consumption.upTo(3)).toBe(3)
  })

  it('releases each handled tool result even if a nested uuid names the next frame', () => {
    const consumption = new RelayedProviderConsumption(() => {})
    const taking = claudeRelaySdkRecordTaking(consumption.taking)
    consumption.pushed(true, 1)
    consumption.pushed(true, 2)
    consumption.pushed(true, 3)
    consumption.pushed(true, 4)
    taking.observe('{"type":"user","message":{"data":,}}\n')
    taking.observe('  \n{"type":"user"}\n')
    taking.observe('{"type":"user","uuid":"first","tool_use_result":{"uuid":"second"}}\n')
    taking.observe('{"type":"user","uuid":"second"}\n')
    taking.handled({ type: 'user' })
    expect(consumption.upTo(4)).toBe(2)
    taking.handled({ type: 'user', uuid: 'first' })
    expect(consumption.upTo(4)).toBe(3)
    taking.handled({ type: 'user', uuid: 'second' })
    expect(consumption.upTo(4)).toBe(4)
  })

  it('rejects ambiguous suffix uuids and malformed anonymous user frames without stalling valid ones', () => {
    const consumption = new RelayedProviderConsumption(() => {})
    const taking = claudeRelaySdkRecordTaking(consumption.taking)
    const frames = [
      // Escaped quote before uuid in a different key name must not fool the suffix lookup.
      '{"type":"user","uuid":"u-escaped-key","foo\\"uuid":"fake"}',
      // Trailing metadata after uuid still matches the outer top-level uuid.
      '{"type":"user","message":{"role":"user","content":"hi"},"uuid":"u-meta","timestamp":"2026-09-28T12:51:16.373Z","isReplay":true}',
      // Trailing duplicate type override falls back to top-level classification.
      '{"type":"user","uuid":"u-overridden","type":"control_response"}',
      // Malformed anonymous user frames (trailing comma, bad escape/ctrl/literal/number/unicode) are ignored.
      '{"type":"user","message":{"arr":[1,]}}',
      '{"type":"user","message":"bad\\qescape"}',
      '{"type":"user","message":"bad\x01ctrl"}',
      '{"type":"user","message":{"flag":tru}}',
      '{"type":"user","message":{"num":01}}',
      '{"type":"user","message":"bad\\u123g"}',
      // Valid anonymous user frame with nested uuid still takes an unnumbered user slot.
      '{"type":"user","message":{"uuid":"u-next","nums":[-0,1.5e+2,true,false,null]}}',
      // Empty uuid falls back to an unnumbered user slot, matching handled({ type: "user", uuid: "" }).
      '{"type":"user","uuid":""}',
      // Malformed trailing sibling after uuid must not claim the next frame's uuid.
      '{"type":"user","uuid":"u-next","arr":[1,]}',
      '{"type":"user","uuid":"u-next"}'
    ]
    frames.forEach((line, index) => {
      consumption.pushed(true, index + 1)
      taking.observe(`${line}\n`)
    })
    taking.handled({ type: 'user', uuid: 'u-escaped-key' })
    expect(consumption.upTo(frames.length)).toBe(1)
    taking.handled({ type: 'user', uuid: 'u-meta' })
    // Frame 3 is TAKEN_ON_REACH once frame 2 is acked.
    expect(consumption.upTo(frames.length)).toBe(3)
    taking.handled({ type: 'user' })
    // Skips malformed frames 4..9 and acks valid anonymous frame 10.
    expect(consumption.upTo(frames.length)).toBe(10)
    taking.handled({ type: 'user', uuid: '' })
    expect(consumption.upTo(frames.length)).toBe(11)
    taking.handled({ type: 'user', uuid: 'u-next' })
    // Skips malformed frame 12 and acks valid frame 13.
    expect(consumption.upTo(frames.length)).toBe(13)
  })
})
