import { describe, expect, it } from 'vitest'
import { createBotMemoryRecord } from '../../../../../bots/soul-memory/bot-memory-record'
import type { RpcContext } from '../../../core'
import { BOT_MEMORY_METHODS } from './bots-memory'

const EDIT_METHOD = BOT_MEMORY_METHODS.find((method) => method.name === 'bots.memory.edit')!

function createEditHarness(initial: string) {
  let disk = initial
  const memory = createBotMemoryRecord({
    readText: async () => disk,
    replaceText: async (_path, before, after) => {
      if (disk !== before) {
        return false
      }
      disk = after
      return true
    },
    writeText: async (_path, text) => {
      disk = text
      return true
    }
  })
  const bots = [{ id: 'bot-a', name: 'a', folder: 'bot-a', folderWorkspaceId: 'home-a' }]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.memory.edit reads only these runtime members.
  const context = {
    caller: undefined,
    runtime: {
      parts: {
        bots: {
          records: {
            assertEnabled: () => {},
            list: () => bots,
            memory
          }
        }
      }
    }
  } as unknown as RpcContext

  return {
    read: () => disk,
    edit: (fact: string, text: string) =>
      EDIT_METHOD.handler(EDIT_METHOD.params.parse({ botId: 'bot-a', fact, text }), context)
  }
}

describe('bots.memory.edit older-client compatibility', () => {
  it('edits space-padded ASCII and full-width pipe dated lines from older clients while preserving the date', async () => {
    const harness = createEditHarness(
      [
        '- 2026-12-29 | old ascii · from: Slack, Dana',
        '- 2026-12-29 ｜ old fullwidth',
        '- 2026-12-29 | drop prefix',
        ''
      ].join('\n')
    )

    await harness.edit('| old ascii', '| new ascii')
    await harness.edit('｜ old fullwidth', '｜ new fullwidth')
    await harness.edit('| drop prefix', 'clean text')

    expect(harness.read()).toBe(
      [
        '- 2026-12-29 new ascii · from: Slack, Dana',
        '- 2026-12-29 new fullwidth',
        '- 2026-12-29 clean text',
        ''
      ].join('\n')
    )
  })

  it('preserves both lines when a legacy pipe edit saves text starting with another date separator', async () => {
    const asciiHarness = createEditHarness(
      '- 2026-12-29 | old · from: Slack, Dana\n- 2026-12-30 20°C\n'
    )
    await asciiHarness.edit('| old', '| - 20°C')
    expect(asciiHarness.read()).toBe(
      '- 2026-12-29 - - 20°C · from: Slack, Dana\n- 2026-12-30 20°C\n'
    )

    const fullwidthHarness = createEditHarness(
      '- 2026-12-29 ｜ old · from: Slack, Dana\n- 2026-12-30 20°C\n'
    )
    await fullwidthHarness.edit('｜ old', '｜ - 20°C')
    expect(fullwidthHarness.read()).toBe(
      '- 2026-12-29 - - 20°C · from: Slack, Dana\n- 2026-12-30 20°C\n'
    )
  })

  it('round-trips modern edits whose intended fact text starts with a space-padded pipe', async () => {
    const harness = createEditHarness('- 2026-12-29 old\n- 2026-12-29 旧\n')

    await harness.edit('old', '| new')
    await harness.edit('旧', '｜ 新')

    expect(harness.read()).toBe('- 2026-12-29 - | new\n- 2026-12-29 - ｜ 新\n')
  })

  it('rejects stale older-client edits when the sent string only appears in the provenance tail', async () => {
    const initial = [
      '- 2026-12-29 old · from: Slack, 2026-12-29|old',
      '- 2026-12-29 full · from: Slack, 2026-12-29｜full',
      '- 2026-12-29 colon · from: Slack, 2026-12-29：colon',
      '- 2026-12-29 spaced · from: Slack, | spaced',
      ''
    ].join('\n')
    const harness = createEditHarness(initial)

    await expect(harness.edit('2026-12-29|old', 'revised')).rejects.toThrow(
      'That memory changed meanwhile. Open it again to edit it.'
    )
    await expect(harness.edit('2026-12-29｜full', 'revised')).rejects.toThrow(
      'That memory changed meanwhile. Open it again to edit it.'
    )
    await expect(harness.edit('2026-12-29：colon', 'revised')).rejects.toThrow(
      'That memory changed meanwhile. Open it again to edit it.'
    )
    await expect(harness.edit('| spaced', '| revised')).rejects.toThrow(
      'That memory changed meanwhile. Open it again to edit it.'
    )
    expect(harness.read()).toBe(initial)
  })

  it('keeps attached legacy date-in-words edits working for full-width colons and ASCII/full-width pipes', async () => {
    const harness = createEditHarness(
      [
        '- 2026-12-29：old colon',
        '- 2026-12-29|old ascii · from: Slack, Dana',
        '- 2026-12-29｜old fullwidth',
        ''
      ].join('\n')
    )

    await harness.edit('2026-12-29：old colon', '2026-12-29：new colon')
    await harness.edit('2026-12-29|old ascii', '2026-12-29|new ascii')
    await harness.edit('2026-12-29｜old fullwidth', '2026-12-29｜new fullwidth')

    expect(harness.read()).toBe(
      [
        '- 2026-12-29：new colon',
        '- 2026-12-29|new ascii · from: Slack, Dana',
        '- 2026-12-29｜new fullwidth',
        ''
      ].join('\n')
    )
  })

  it('rejects ambiguous edits when modern and legacy pipe matches point to different lines', async () => {
    const ascii = ['- 2026-12-29 | old', '- 2026-12-30 | | old', ''].join('\n')
    const asciiHarness = createEditHarness(ascii)
    await expect(asciiHarness.edit('| old', '| new')).rejects.toThrow(
      'That memory changed meanwhile. Open it again to edit it.'
    )
    expect(asciiHarness.read()).toBe(ascii)

    const fullwidth = ['- 2026-12-29 ｜ old', '- 2026-12-30 ｜ ｜ old', ''].join('\n')
    const fullwidthHarness = createEditHarness(fullwidth)
    await expect(fullwidthHarness.edit('｜ old', '｜ new')).rejects.toThrow(
      'That memory changed meanwhile. Open it again to edit it.'
    )
    expect(fullwidthHarness.read()).toBe(fullwidth)
  })

  it('rejects single-line edits when another line shares the same parsed fact key instead of appending or silently no-oping', async () => {
    const ascii = ['- 2026-12-29 | old', '- 2026-12-30 old', ''].join('\n')
    const asciiHarness = createEditHarness(ascii)
    await expect(asciiHarness.edit('| old', '| new')).rejects.toThrow(
      'That memory changed meanwhile. Open it again to edit it.'
    )
    expect(asciiHarness.read()).toBe(ascii)

    const fullwidth = ['- 2026-12-29 ｜ old', '- 2026-12-30 old', ''].join('\n')
    const fullwidthHarness = createEditHarness(fullwidth)
    await expect(fullwidthHarness.edit('｜ old', '｜ new')).rejects.toThrow(
      'That memory changed meanwhile. Open it again to edit it.'
    )
    expect(fullwidthHarness.read()).toBe(fullwidth)

    const asciiExistingTarget = [
      '- 2026-12-29 | old',
      '- 2026-12-30 old',
      '- 2026-12-31 new',
      ''
    ].join('\n')
    const asciiExistingHarness = createEditHarness(asciiExistingTarget)
    await expect(asciiExistingHarness.edit('| old', '| new')).rejects.toThrow(
      'That memory changed meanwhile. Open it again to edit it.'
    )
    expect(asciiExistingHarness.read()).toBe(asciiExistingTarget)

    const fullwidthExistingTarget = [
      '- 2026-12-29 ｜ old',
      '- 2026-12-30 old',
      '- 2026-12-31 new',
      ''
    ].join('\n')
    const fullwidthExistingHarness = createEditHarness(fullwidthExistingTarget)
    await expect(fullwidthExistingHarness.edit('｜ old', '｜ new')).rejects.toThrow(
      'That memory changed meanwhile. Open it again to edit it.'
    )
    expect(fullwidthExistingHarness.read()).toBe(fullwidthExistingTarget)
  })

  it('preserves provenance when an older client edits a bare pipe line with provenance', async () => {
    const asciiHarness = createEditHarness('- 2026-12-29 | · from: Slack, Dana\n')
    await asciiHarness.edit('|', '| new')
    expect(asciiHarness.read()).toBe('- 2026-12-29 - | new · from: Slack, Dana\n')

    const fullwidthHarness = createEditHarness('- 2026-12-29 ｜ · from: Slack, Dana\n')
    await fullwidthHarness.edit('｜', '｜ new')
    expect(fullwidthHarness.read()).toBe('- 2026-12-29 - ｜ new · from: Slack, Dana\n')

    const attachedHarness = createEditHarness('- 2026-12-29｜ · from: Slack, Dana\n')
    await attachedHarness.edit('2026-12-29｜', '2026-12-29｜new')
    expect(attachedHarness.read()).toBe('- 2026-12-29｜new · from: Slack, Dana\n')
  })
})
