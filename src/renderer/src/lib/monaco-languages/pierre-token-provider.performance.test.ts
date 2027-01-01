// Perf contract for #66037: one multi-cursor event splices Pierre lines once and only retokenizes edited lines.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import type * as Monaco from 'monaco-editor'
import { init, LiveTokenizer, tokenNames } from '@pierre/highlights/core'
import {
  createPierreTokensProviderFromRuntime,
  defaultPierreScopeMapper
} from './pierre-token-provider'

const require = createRequire(import.meta.url)
beforeAll(() => {
  init(new WebAssembly.Module(readFileSync(require.resolve('@pierre/highlights/highlights.wasm'))))
})

type SplicingState = Monaco.languages.IState & {
  orcaSpliceLines(changes: Monaco.editor.IModelContentChange[]): void
}

function createProvider(): Monaco.languages.TokensProvider {
  const runtime = { LiveTokenizer, tokenNames }
  return createPierreTokensProviderFromRuntime(
    runtime,
    'groovy',
    defaultPierreScopeMapper('groovy')
  )
}

it('retokenizes only edited lines after a batched multi-cursor edit', () => {
  const provider = createProvider()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the Monaco patch calls this hook on the provider's initial state.
  const initial = provider.getInitialState() as SplicingState
  let doc = Array.from({ length: 2000 }, (_, i) => (i % 3 ? `int a${i} = 1` : '/* c */ foo()'))
  let states: (Monaco.languages.IState | null)[] = doc.map(() => null)
  let tokens: Monaco.languages.IToken[][] = doc.map(() => [])
  let invalid = doc.map(() => true)
  // Mirrors Monaco's state store: retokenize from the first invalid line until end states converge.
  const retokenize = (): number => {
    let calls = 0
    for (let i = invalid.indexOf(true); i !== -1; i = invalid.indexOf(true, i)) {
      calls++
      const result = provider.tokenize(doc[i], i === 0 ? initial : states[i - 1]!)
      tokens[i] = result.tokens
      invalid[i] = false
      if (!states[i]?.equals(result.endState)) {
        states[i] = result.endState
        invalid[i + 1] = i + 1 < doc.length
      }
    }
    return calls
  }
  retokenize()

  // 100 cursors, bottom to top: each splits its line and edits the same line's start.
  const changes: Monaco.editor.IModelContentChange[] = []
  for (let line = 1981; line >= 1; line -= 20) {
    const end = doc[line - 1].length + 1
    changes.push(
      {
        range: { startLineNumber: line, startColumn: end, endLineNumber: line, endColumn: end },
        text: '\nint b = 2',
        rangeOffset: 0,
        rangeLength: 0
      },
      {
        range: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 },
        text: 'x',
        rangeOffset: 0,
        rangeLength: 0
      }
    )
  }
  for (const { range, text } of changes) {
    const i = range.startLineNumber - 1
    const pieces = (
      doc[i].slice(0, range.startColumn - 1) +
      text +
      doc[i].slice(range.endColumn - 1)
    ).split('\n')
    doc.splice(i, 1, ...pieces)
    states.splice(i, 0, ...Array<null>(pieces.length - 1).fill(null))
    tokens.splice(i, 1, ...pieces.map(() => []))
    invalid.splice(i, 1, ...pieces.map(() => true))
  }
  initial.orcaSpliceLines(changes)

  // 200 edited lines plus the lines whose tokens Pierre reports changed; same as applying each change alone.
  expect(retokenize()).toBe(234)
  const fresh = createProvider()
  let state = fresh.getInitialState()
  expect(tokens).toEqual(
    doc.map((line) => {
      const result = fresh.tokenize(line, state)
      state = result.endState
      return result.tokens
    })
  )
})

type FinalizationRegistration = {
  target: object
  heldValue: unknown
  unregisterToken?: object
  finalize: () => void
}

type TrackedTokenizerRecord = {
  disposeCount: number
  failApplyEdits: boolean
}

function isSplicingState(state: Monaco.languages.IState): state is SplicingState {
  return 'orcaSpliceLines' in state && typeof state.orcaSpliceLines === 'function'
}

function installWeakHooks() {
  const registrations: FinalizationRegistration[] = []
  const unregistered: object[] = []
  const weakRefTargets: object[] = []
  const deadTargets = new WeakSet<object>()

  class StubWeakRef<T extends object> {
    readonly #target: T
    constructor(target: T) {
      this.#target = target
      weakRefTargets.push(target)
    }
    deref(): T | undefined {
      return deadTargets.has(this.#target) ? undefined : this.#target
    }
  }

  class StubFinalizationRegistry<T> {
    readonly #callback: (heldValue: T) => void
    constructor(callback: (heldValue: T) => void) {
      this.#callback = callback
    }
    register(target: object, heldValue: T, unregisterToken?: object): void {
      registrations.push({
        target,
        heldValue,
        unregisterToken,
        finalize: () => this.#callback(heldValue)
      })
    }
    unregister(unregisterToken: object): boolean {
      unregistered.push(unregisterToken)
      const before = registrations.length
      for (let i = registrations.length - 1; i >= 0; i--) {
        if (registrations[i].unregisterToken === unregisterToken) {
          registrations.splice(i, 1)
        }
      }
      return registrations.length < before
    }
  }

  vi.stubGlobal('WeakRef', StubWeakRef)
  vi.stubGlobal('FinalizationRegistry', StubFinalizationRegistry)

  return {
    registrations,
    unregistered,
    weakRefTargets,
    markDead: (target: object) => {
      deadTargets.add(target)
    }
  }
}

async function createIsolatedTrackedProvider() {
  vi.resetModules()
  const mod = await import('./pierre-token-provider')
  const created: TrackedTokenizerRecord[] = []

  const TrackedLiveTokenizer = new Proxy(LiveTokenizer, {
    construct(target, args: ConstructorParameters<typeof LiveTokenizer>) {
      const instance = new target(...args)
      const record: TrackedTokenizerRecord = {
        disposeCount: 0,
        failApplyEdits: false
      }
      created.push(record)
      const origDispose = instance.dispose.bind(instance)
      instance.dispose = () => {
        record.disposeCount++
        origDispose()
      }
      const origApplyEdits = instance.applyEdits.bind(instance)
      instance.applyEdits = (edits, editOptions) => {
        if (record.failApplyEdits) {
          throw new Error('simulated lexer failure')
        }
        return origApplyEdits(edits, editOptions)
      }
      return instance
    }
  })

  const provider = mod.createPierreTokensProviderFromRuntime(
    { LiveTokenizer: TrackedLiveTokenizer, tokenNames },
    'groovy',
    mod.defaultPierreScopeMapper('groovy')
  )
  return { provider, created }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

// Perf contract for #101001: weak session refs release disposed Pierre WASM tokenizers via FinalizationRegistry and capacity sweep.
it('disposed_session_finalization_releases_wasm_tokenizer', async () => {
  const weakHooks = installWeakHooks()
  const { provider, created } = await createIsolatedTrackedProvider()

  provider.tokenize('int a0 = 1', provider.getInitialState())
  expect(created).toHaveLength(1)
  expect(weakHooks.registrations).toHaveLength(1)

  const [registration] = weakHooks.registrations
  expect(typeof registration.heldValue).toBe('number')
  expect(registration.unregisterToken).toBeDefined()
  expect(registration.unregisterToken).not.toBe(registration.target)
  expect(weakHooks.weakRefTargets).toContain(registration.target)
  expect(created[0].disposeCount).toBe(0)

  weakHooks.markDead(registration.target)
  registration.finalize()
  expect(created[0].disposeCount).toBe(1)

  // Calling the callback again must be a no-op because the entry was already deleted.
  registration.finalize()
  expect(created[0].disposeCount).toBe(1)

  // All 16 slots are free again, so 16 new live sessions must not evict one another.
  const liveStates: Monaco.languages.IState[] = []
  for (let i = 1; i <= 16; i++) {
    liveStates.push(provider.tokenize(`int a${i} = ${i}`, provider.getInitialState()).endState)
  }
  expect(liveStates).toHaveLength(16)
  expect(created.slice(1).map((record) => record.disposeCount)).toEqual(Array<number>(16).fill(0))
})

it('dead_entries_are_swept_before_evicting_live_sessions', async () => {
  const weakHooks = installWeakHooks()
  const { provider, created } = await createIsolatedTrackedProvider()

  const initialStates: Monaco.languages.IState[] = []
  for (let i = 0; i < 16; i++) {
    const initial = provider.getInitialState()
    initialStates.push(initial)
    provider.tokenize(`int s${i} = ${i}`, initial)
  }
  expect(created).toHaveLength(16)
  expect(weakHooks.registrations).toHaveLength(16)

  // Mark non-oldest entries dead so naive LRU eviction of session 0 fails.
  const deadToken1 = weakHooks.registrations[1].unregisterToken
  const deadToken5 = weakHooks.registrations[5].unregisterToken
  weakHooks.markDead(weakHooks.registrations[1].target)
  weakHooks.markDead(weakHooks.registrations[5].target)

  // 17th session sweeps both dead entries and keeps every live session alive.
  provider.tokenize('int s16 = 16', provider.getInitialState())
  const expectedAfter17 = Array<number>(17).fill(0)
  expectedAfter17[1] = 1
  expectedAfter17[5] = 1
  expect(created.map((record) => record.disposeCount)).toEqual(expectedAfter17)
  expect(weakHooks.unregistered).toEqual([deadToken1, deadToken5])

  // One more slot was freed by sweeping both dead entries, so an 18th session keeps all live sessions.
  provider.tokenize('int s17 = 17', provider.getInitialState())
  expect(created.map((record) => record.disposeCount)).toEqual([...expectedAfter17, 0])
  expect(weakHooks.unregistered).toEqual([deadToken1, deadToken5])

  // Live session 2 remains cached, so re-tokenizing it reuses its existing tokenizer.
  provider.tokenize('int s2 = 2', initialStates[2])
  expect(created).toHaveLength(18)
})

it('live_sessions_still_evict_lru_and_rehydrate_cleanly', async () => {
  const weakHooks = installWeakHooks()
  const { provider, created } = await createIsolatedTrackedProvider()

  const initials: Monaco.languages.IState[] = []
  const line0Ends: Monaco.languages.IState[] = []
  const expectedLine0Tokens: Monaco.languages.IToken[][] = []
  const expectedLine1Tokens: Monaco.languages.IToken[][] = []

  for (let i = 0; i < 16; i++) {
    const initial = provider.getInitialState()
    const r0 = provider.tokenize('/* c */ foo()', initial)
    const r1 = provider.tokenize(`int v${i} = ${i}`, r0.endState)
    initials.push(initial)
    line0Ends.push(r0.endState)
    expectedLine0Tokens.push(r0.tokens)
    expectedLine1Tokens.push(r1.tokens)
  }
  expect(weakHooks.registrations).toHaveLength(16)
  const session1HeldValue = weakHooks.registrations[1].heldValue
  const session1FirstToken = weakHooks.registrations[1].unregisterToken

  // Touch session 0 so session 1 becomes the least-recently-used live entry.
  provider.tokenize('/* c */ foo()', initials[0])

  // 17th live session evicts session 1 and unregisters its stale finalizer token.
  provider.tokenize('int v16 = 16', provider.getInitialState())
  expect(created).toHaveLength(17)
  expect(created[1].disposeCount).toBe(1)
  expect(created[0].disposeCount).toBe(0)
  expect(weakHooks.unregistered).toContain(session1FirstToken)
  expect(
    weakHooks.registrations.filter((entry) => entry.heldValue === session1HeldValue)
  ).toHaveLength(0)
  expect(created.slice(2).map((record) => record.disposeCount)).toEqual(Array<number>(15).fill(0))

  // Rehydrate evicted session 1, confirm tokens match, and verify it re-registers with FinalizationRegistry.
  const rehydrated0 = provider.tokenize('/* c */ foo()', initials[1])
  const rehydrated1 = provider.tokenize('int v1 = 1', line0Ends[1])
  expect(created).toHaveLength(18)
  expect(rehydrated0.tokens).toEqual(expectedLine0Tokens[1])
  expect(rehydrated1.tokens).toEqual(expectedLine1Tokens[1])
  expect(created[2].disposeCount).toBe(1)
  const session1RehydratedRegs = weakHooks.registrations.filter(
    (entry) => entry.heldValue === session1HeldValue
  )
  expect(session1RehydratedRegs).toHaveLength(1)
  const [session1NewReg] = session1RehydratedRegs
  expect(session1NewReg.unregisterToken).toBeDefined()
  expect(session1NewReg.unregisterToken).not.toBe(session1FirstToken)
  expect(created[17].disposeCount).toBe(0)
  weakHooks.markDead(session1NewReg.target)
  session1NewReg.finalize()
  expect(created[17].disposeCount).toBe(1)
})

it('splice_error_disposes_and_unregisters_active_tokenizer_before_rehydrating', async () => {
  const weakHooks = installWeakHooks()
  const { provider, created } = await createIsolatedTrackedProvider()

  const initial = provider.getInitialState()
  if (!isSplicingState(initial)) {
    throw new Error('Expected initial state to expose orcaSpliceLines')
  }
  const r0 = provider.tokenize('/* c */ foo()', initial)
  provider.tokenize('int x = 1', r0.endState)
  expect(created).toHaveLength(1)
  expect(weakHooks.registrations).toHaveLength(1)
  const firstHeldValue = weakHooks.registrations[0].heldValue
  const firstToken = weakHooks.registrations[0].unregisterToken

  created[0].failApplyEdits = true
  initial.orcaSpliceLines([
    {
      range: { startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 1 },
      text: 'const ',
      rangeOffset: 0,
      rangeLength: 0
    }
  ])

  expect(created[0].disposeCount).toBe(1)
  expect(weakHooks.unregistered).toEqual([firstToken])
  expect(weakHooks.registrations).toHaveLength(0)

  const rehydrated1 = provider.tokenize('const int x = 1', r0.endState)
  expect(created).toHaveLength(2)
  expect(created[1].disposeCount).toBe(0)
  expect(weakHooks.registrations).toHaveLength(1)
  expect(weakHooks.registrations[0].heldValue).toBe(firstHeldValue)
  expect(weakHooks.registrations[0].unregisterToken).toBeDefined()
  expect(weakHooks.registrations[0].unregisterToken).not.toBe(firstToken)

  const fresh = createProvider()
  const fresh0 = fresh.tokenize('/* c */ foo()', fresh.getInitialState())
  const fresh1 = fresh.tokenize('const int x = 1', fresh0.endState)
  expect(rehydrated1.tokens).toEqual(fresh1.tokens)
})

it('idle_sweep_and_finalization_share_cleanup_and_timer_lifecycle', async () => {
  vi.useFakeTimers()
  try {
    const weakHooks = installWeakHooks()
    const { provider, created } = await createIsolatedTrackedProvider()

    provider.tokenize('int idle = 1', provider.getInitialState())
    expect(created).toHaveLength(1)
    expect(weakHooks.registrations).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(1)

    const [firstReg] = weakHooks.registrations
    vi.advanceTimersByTime(60_000)

    expect(created[0].disposeCount).toBe(1)
    expect(weakHooks.unregistered).toEqual([firstReg.unregisterToken])
    expect(weakHooks.registrations).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)

    firstReg.finalize()
    expect(created[0].disposeCount).toBe(1)

    provider.tokenize('int finalized = 1', provider.getInitialState())
    expect(created).toHaveLength(2)
    expect(weakHooks.registrations).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(1)

    const [secondReg] = weakHooks.registrations
    weakHooks.markDead(secondReg.target)
    secondReg.finalize()

    expect(created[1].disposeCount).toBe(1)
    expect(weakHooks.unregistered).toEqual([firstReg.unregisterToken, secondReg.unregisterToken])
    expect(weakHooks.registrations).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)

    provider.tokenize('int rearmed = 1', provider.getInitialState())
    expect(created).toHaveLength(3)
    expect(weakHooks.registrations).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(1)
    const [thirdReg] = weakHooks.registrations

    vi.advanceTimersByTime(60_000)
    expect(created[2].disposeCount).toBe(1)
    expect(weakHooks.unregistered).toEqual([
      firstReg.unregisterToken,
      secondReg.unregisterToken,
      thirdReg.unregisterToken
    ])
    expect(weakHooks.registrations).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)

    const sessionA = provider.tokenize('int a0 = 1', provider.getInitialState()).endState
    expect(created).toHaveLength(4)
    expect(vi.getTimerCount()).toBe(1)
    const regA = weakHooks.registrations[0]

    vi.advanceTimersByTime(30_000)
    provider.tokenize('int b0 = 1', provider.getInitialState())
    expect(created).toHaveLength(5)
    expect(vi.getTimerCount()).toBe(1)
    const regB = weakHooks.registrations[1]

    vi.advanceTimersByTime(10_000)
    provider.tokenize('int a1 = 2', sessionA)
    expect(created).toHaveLength(5)
    expect(vi.getTimerCount()).toBe(1)

    vi.advanceTimersByTime(20_000)
    expect(created[3].disposeCount).toBe(0)
    expect(created[4].disposeCount).toBe(0)
    expect(vi.getTimerCount()).toBe(1)

    vi.advanceTimersByTime(30_000)
    expect(created[3].disposeCount).toBe(0)
    expect(created[4].disposeCount).toBe(1)
    expect(weakHooks.unregistered).toEqual([
      firstReg.unregisterToken,
      secondReg.unregisterToken,
      thirdReg.unregisterToken,
      regB.unregisterToken
    ])
    expect(vi.getTimerCount()).toBe(1)

    vi.advanceTimersByTime(10_000)
    expect(created[3].disposeCount).toBe(1)
    expect(weakHooks.unregistered).toEqual([
      firstReg.unregisterToken,
      secondReg.unregisterToken,
      thirdReg.unregisterToken,
      regB.unregisterToken,
      regA.unregisterToken
    ])
    expect(weakHooks.registrations).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
