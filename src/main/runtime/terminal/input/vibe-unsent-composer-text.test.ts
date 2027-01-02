import { afterEach, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { providerScreenHoldsUnsentText } from './agent-composer-unsent-text'
import { evaluatePtyDeliveryHold } from '../wait/terminal-delivery-hold'

const screens = {
  empty: ['>'],
  typed: ['> unfinished draft'],
  wrapped: ['>', 'second line'],
  pasted: ['> [Pasted 4210 characters]']
}

function frame(rows: string[]): string {
  const lines = [
    '────────────── fixture · auto approve ─',
    ...rows,
    '──────────────────────────────────────',
    '← sessions · /synthetic/folder   ctx 0/400k'
  ].join('\r\n')
  return `\x1b[H\x1b[2J${lines}\x1b[2;3H`
}

const runtime = new OrcaRuntimeService(null)

async function show(ptyId: string, screen?: string): Promise<void> {
  runtime.parts.registry.registerPty(ptyId, 'synthetic-folder')
  runtime.parts.records.ptysById.get(ptyId)!.launchAgent = 'mistral-vibe'
  if (screen !== undefined) {
    runtime.parts.ingestion.onPtyData(ptyId, screen, 1)
    await runtime.parts.screens.headlessTerminals.get(ptyId)!.writeChain
  } else {
    runtime.parts.screens.synchronizePtyOutputSequenceFromProvider(ptyId, {
      value: 1,
      generation: 'continued'
    })
  }
}

function deliveryHold(ptyId: string) {
  return evaluatePtyDeliveryHold({
    ptyId,
    facts: runtime.parts.records.terminalRunFacts,
    state: runtime.parts.screens.terminalScreens.wholeModel(ptyId),
    hydrationPending: false,
    agent: 'mistral-vibe',
    providerHasDraft: runtime.parts.input.unsentComposerText.providerScreenHasDraft(
      ptyId,
      'mistral-vibe'
    )
  })
}

const shown: string[] = []
afterEach(async () => {
  for (const ptyId of shown.splice(0)) {
    await runtime.parts.exits.onPtyExit(ptyId, 0)
  }
})

it('preserves Vibe unsent text across live and restored screens without treating an unknown frame as empty', async () => {
  const providerFrames = new Map<string, string>()
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => 'vibe',
    getSize: () => ({ cols: 100, rows: 30 }),
    serializeProviderBuffer: async (ptyId) => {
      const data = providerFrames.get(ptyId)
      return data ? { data, cols: 100, rows: 30, seq: 1, source: 'headless' } : null
    }
  })
  const results: [string, boolean | null][] = []
  const held: string[] = []
  for (const [name, rows] of Object.entries(screens)) {
    for (const restored of [false, true]) {
      const ptyId = `${restored ? 'restored' : 'live'}-${name}`
      providerFrames.set(ptyId, frame(rows))
      await show(ptyId, restored ? undefined : frame(rows))
      shown.push(ptyId)
      results.push([ptyId, await runtime.parts.input.readUnsentText(ptyId)])
      if (deliveryHold(ptyId) === 'draft') {
        held.push(ptyId)
      }
    }
  }
  expect(results).toEqual([
    ['live-empty', false],
    ['restored-empty', false],
    ['live-typed', true],
    ['restored-typed', true],
    ['live-wrapped', true],
    ['restored-wrapped', true],
    ['live-pasted', true],
    ['restored-pasted', true]
  ])
  expect(held).toEqual([
    'live-typed',
    'restored-typed',
    'live-wrapped',
    'restored-wrapped',
    'live-pasted',
    'restored-pasted'
  ])
  await show('mid-frame', `${frame(screens.typed)}\x1b[?2026h`)
  await show('unreadable')
  shown.push('mid-frame', 'unreadable')
  expect(await runtime.parts.input.readUnsentText('mid-frame')).toBeNull()
  expect(await runtime.parts.input.readUnsentText('unreadable')).toBeNull()
  expect(
    providerScreenHoldsUnsentText({ lines: [], draft: 'dim suggestion' }, 'mistral-vibe', false)
  ).toBeNull()
})
