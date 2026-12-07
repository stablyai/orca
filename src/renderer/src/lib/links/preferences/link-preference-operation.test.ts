import { createStore } from 'zustand/vanilla'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type * as OperationModule from './link-preference-operation'
import type { LinkPreferenceWriter, LinkWriteAcknowledgement } from './link-preference-operation'
import type { LinkPreferenceFields } from './link-preference-publication'
import { getDefaultPersistedState } from '../../../../../shared/orca-profiles/constants'

const accepted = (fields: LinkPreferenceFields): GlobalSettings => ({
  ...getDefaultPersistedState('/home/tester').settings,
  ...fields
})

const notices = vi.hoisted((): { shown: unknown[]; dismissed: number; throws: boolean } => ({
  shown: [],
  dismissed: 0,
  throws: false
}))
vi.mock('./link-preference-notice', () => ({
  showLinkPreferenceNotice: (notice: unknown) => {
    notices.shown.push(notice)
    if (notices.throws) {
      throw new Error('notice render failed')
    }
  },
  dismissLinkPreferenceNotice: () => {
    notices.dismissed += 1
  }
}))

let ops: typeof OperationModule

const ORCA = {
  openLinksInApp: true,
  httpLinkClickBehavior: 'open',
  openLinksInAppPreferencePrompted: true
} as const

function writer(overrides: Partial<LinkPreferenceWriter> = {}): LinkPreferenceWriter & {
  writes: unknown[]
} {
  const writes: unknown[] = []
  return {
    writes,
    updateSettingsOrThrow: async (updates, onAcknowledged) => {
      writes.push(updates)
      onAcknowledged(accepted(updates))
    },
    reconcile: async () => null,
    ...overrides
  }
}

beforeEach(async () => {
  vi.resetModules()
  notices.shown = []
  notices.dismissed = 0
  notices.throws = false
  ops = await import('./link-preference-operation')
})

describe('Remember operation', () => {
  it('writes once after admission and announces the saved browser', async () => {
    const w = writer()
    const op = ops.beginLinkPreferenceOperation('remember', ORCA)
    expect(ops.admitLinkPreferenceOperation(op, 'admitted')).toBe(true)
    await ops.writeLinkPreference(op, w)
    expect(w.writes).toEqual([ORCA])
    expect(notices.shown).toEqual([{ kind: 'saved', openLinksInApp: true }])
  })

  it.each(['refused', 'failed', 'superseded'] as const)(
    'never writes when the open was %s',
    async (outcome) => {
      const w = writer()
      const op = ops.beginLinkPreferenceOperation('remember', ORCA)
      expect(ops.admitLinkPreferenceOperation(op, outcome)).toBe(false)
      await ops.writeLinkPreference(op, w)
      expect(w.writes).toEqual([])
      expect(notices.shown).toEqual([])
    }
  )

  it('yields to a newer choice in this window made before admission', async () => {
    const w = writer()
    const remember = ops.beginLinkPreferenceOperation('remember', ORCA)
    ops.beginLinkPreferenceOperation('settings', { httpLinkClickBehavior: 'ask' })
    expect(ops.admitLinkPreferenceOperation(remember, 'admitted')).toBe(false)
    await ops.writeLinkPreference(remember, w)
    expect(w.writes).toEqual([])
  })

  it('yields to another window choosing differently before admission', async () => {
    const w = writer()
    const remember = ops.beginLinkPreferenceOperation('remember', ORCA)
    ops.noteIncomingLinkPatch({ httpLinkClickBehavior: 'ask' }, { httpLinkClickBehavior: 'open' })
    expect(ops.admitLinkPreferenceOperation(remember, 'admitted')).toBe(false)
    await ops.writeLinkPreference(remember, w)
    expect(w.writes).toEqual([])
  })

  it('yields when another window re-picks Ask and only the prompted flag changes', async () => {
    const w = writer()
    const remember = ops.beginLinkPreferenceOperation('remember', ORCA)
    ops.noteIncomingLinkPatch(
      { httpLinkClickBehavior: 'ask', openLinksInAppPreferencePrompted: true },
      { httpLinkClickBehavior: 'ask', openLinksInAppPreferencePrompted: false }
    )
    expect(ops.admitLinkPreferenceOperation(remember, 'admitted')).toBe(false)
    await ops.writeLinkPreference(remember, w)
    expect(w.writes).toEqual([])
  })

  it('applies reply-first supersession once and keeps the already-issued acknowledgment', async () => {
    const { applyArrivedLinkFields } = await import('./link-preference-publication')
    const settings = createStore<{ settings: GlobalSettings | null }>(() => ({
      settings: accepted({
        openLinksInApp: false,
        httpLinkClickBehavior: 'open',
        openLinksInAppPreferencePrompted: false
      })
    }))
    let changes = 0
    const unsubscribe = ops.onNewLinkPreferenceChoice(() => {
      changes += 1
    })
    try {
      const superseded = ops.beginLinkPreferenceOperation('remember', ORCA)
      changes = 0
      applyArrivedLinkFields(settings.setState, { openLinksInAppPreferencePrompted: true })
      ops.noteIncomingLinkPatch(
        { openLinksInAppPreferencePrompted: true },
        settings.getState().settings
      )
      expect(changes).toBe(1)
      expect(ops.admitLinkPreferenceOperation(superseded, 'admitted')).toBe(false)
      const w = writer()
      await ops.writeLinkPreference(superseded, w)
      expect(w.writes).toEqual([])

      const current = ops.beginLinkPreferenceOperation('remember', ORCA)
      changes = 0
      applyArrivedLinkFields(settings.setState, { openLinksInApp: false })
      expect(changes).toBe(0)
      expect(ops.admitLinkPreferenceOperation(current, 'admitted')).toBe(true)
      await ops.writeLinkPreference(current, {
        ...w,
        updateSettingsOrThrow: async (updates, acknowledge) => {
          w.writes.push(updates)
          applyArrivedLinkFields(settings.setState, { openLinksInApp: true }, acknowledge)
          acknowledge(accepted(settings.getState().settings ?? {}))
        }
      })
      // The write's own reply is this window's echo, not another window's choice (F2).
      expect(changes).toBe(0)
      expect(w.writes).toEqual([ORCA])
      expect(notices.shown).toEqual([{ kind: 'saved', openLinksInApp: true }])
    } finally {
      unsubscribe()
    }
  })

  it('shows no notice when the acknowledged state already carries a later change', async () => {
    const op = ops.beginLinkPreferenceOperation('remember', ORCA)
    ops.admitLinkPreferenceOperation(op, 'admitted')
    await ops.writeLinkPreference(
      op,
      writer({
        updateSettingsOrThrow: async (_updates, onAcknowledged) =>
          onAcknowledged(accepted({ openLinksInApp: false, httpLinkClickBehavior: 'open' }))
      })
    )
    expect(notices.shown).toEqual([])
  })

  it('dismisses a shown notice when the link fields move away from it', async () => {
    const op = ops.beginLinkPreferenceOperation('remember', ORCA)
    ops.admitLinkPreferenceOperation(op, 'admitted')
    await ops.writeLinkPreference(op, writer())
    ops.noteLinkFieldsArrived({ openLinksInApp: true, httpLinkClickBehavior: 'ask' })
    expect(notices.dismissed).toBe(1)
  })
})

describe('older replies against a newer selection (F2)', () => {
  const SYSTEM = {
    openLinksInApp: false,
    httpLinkClickBehavior: 'open',
    openLinksInAppPreferencePrompted: true
  } as const

  async function windowStore() {
    const { applyArrivedLinkFields } = await import('./link-preference-publication')
    const settings = createStore<{ settings: GlobalSettings | null }>(() => ({
      settings: accepted({
        openLinksInApp: false,
        httpLinkClickBehavior: 'ask',
        openLinksInAppPreferencePrompted: false
      })
    }))
    return {
      settings,
      arrive: (fields: LinkPreferenceFields, replyTo?: LinkWriteAcknowledgement) =>
        applyArrivedLinkFields(settings.setState, fields, replyTo)
    }
  }

  it("keeps B when A's held reply lands after B was selected", async () => {
    const { arrive } = await windowStore()
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const a = ops.beginLinkPreferenceOperation('remember', ORCA)
    ops.admitLinkPreferenceOperation(a, 'admitted')
    const writingA = ops.writeLinkPreference(a, {
      ...writer(),
      updateSettingsOrThrow: async (updates, acknowledge) => {
        await held
        arrive(updates, acknowledge)
        acknowledge(accepted(updates))
      }
    })
    const b = ops.beginLinkPreferenceOperation('remember', SYSTEM)
    release()
    await writingA
    expect(ops.admitLinkPreferenceOperation(b, 'admitted')).toBe(true)
    const w = writer()
    await ops.writeLinkPreference(b, w)
    expect(w.writes).toEqual([SYSTEM])
    // A is no longer the newest choice, so only B announces.
    expect(notices.shown).toEqual([{ kind: 'saved', openLinksInApp: false }])
  })

  it("ends B when a reply first shows another window's choice, and its later broadcast is a no-op", async () => {
    const { settings, arrive } = await windowStore()
    const b = ops.beginLinkPreferenceOperation('remember', ORCA)
    let changes = 0
    const unsubscribe = ops.onNewLinkPreferenceChoice(() => {
      changes += 1
    })
    try {
      // A reply to an unrelated write carries the second window's choice before its broadcast.
      arrive({ httpLinkClickBehavior: 'open', openLinksInAppPreferencePrompted: true })
      expect(changes).toBe(1)
      ops.noteIncomingLinkPatch(
        { httpLinkClickBehavior: 'open', openLinksInAppPreferencePrompted: true },
        settings.getState().settings
      )
      expect(changes).toBe(1)
      expect(ops.admitLinkPreferenceOperation(b, 'admitted')).toBe(false)
    } finally {
      unsubscribe()
    }
  })

  it('still yields to a reply that carries more than its own in-flight write', async () => {
    const { arrive } = await windowStore()
    const a = ops.beginLinkPreferenceOperation('settings', { httpLinkClickBehavior: 'open' })
    let b: ReturnType<typeof ops.beginLinkPreferenceOperation> | undefined
    await ops.writeLinkPreference(a, {
      ...writer(),
      updateSettingsOrThrow: async (updates, acknowledge) => {
        b = ops.beginLinkPreferenceOperation('remember', ORCA)
        // Another window also switched the browser; A's write does not explain that field.
        arrive({ ...updates, openLinksInApp: true }, acknowledge)
        acknowledge(accepted({ ...updates, openLinksInApp: true }))
      }
    })
    expect(ops.admitLinkPreferenceOperation(b!, 'admitted')).toBe(false)
  })
})

describe('a reply names the write it answers (C16)', () => {
  const ASK_SYSTEM = {
    openLinksInApp: false,
    httpLinkClickBehavior: 'ask',
    openLinksInAppPreferencePrompted: true
  } as const
  const ASK_ORCA = { ...ASK_SYSTEM, openLinksInApp: true } as const
  const REMEMBER_SYSTEM = {
    openLinksInApp: false,
    httpLinkClickBehavior: 'open',
    openLinksInAppPreferencePrompted: true
  } as const

  /** A local Orca write whose reply is held, then System from a second window, then Remember System waiting on admission. */
  async function heldOrcaThenRememberSystem() {
    const { applyArrivedLinkFields } = await import('./link-preference-publication')
    const settings = createStore<{ settings: GlobalSettings | null }>(() => ({
      settings: accepted(ASK_SYSTEM)
    }))
    const broadcast = (patch: LinkPreferenceFields) => {
      const before = settings.getState().settings
      settings.setState((state) => ({ settings: { ...state.settings!, ...patch } }))
      ops.noteIncomingLinkPatch(patch, before)
    }
    let releaseOrca!: () => void
    const orcaReplyHeld = new Promise<void>((resolve) => {
      releaseOrca = resolve
    })
    const orca = ops.beginLinkPreferenceOperation('settings', { openLinksInApp: true })
    const writingOrca = ops.writeLinkPreference(orca, {
      ...writer(),
      updateSettingsOrThrow: async (_updates, acknowledge) => {
        await orcaReplyHeld
        applyArrivedLinkFields(settings.setState, ASK_ORCA, acknowledge)
        acknowledge(accepted(ASK_ORCA))
      }
    })
    broadcast({ openLinksInApp: false })
    const rememberSystem = ops.beginLinkPreferenceOperation('remember', REMEMBER_SYSTEM)
    const fullReply = (replyTo?: LinkWriteAcknowledgement) =>
      applyArrivedLinkFields(settings.setState, ASK_ORCA, replyTo)
    return { rememberSystem, releaseOrca, writingOrca, fullReply }
  }

  it('cancels the held Remember when an unrelated reply carries the newer Orca choice', async () => {
    const { rememberSystem, releaseOrca, writingOrca, fullReply } =
      await heldOrcaThenRememberSystem()
    // The second window switched back to Orca; an unrelated write's reply shows it before the broadcast.
    fullReply(() => {})
    expect(ops.admitLinkPreferenceOperation(rememberSystem, 'admitted')).toBe(false)
    const w = writer()
    await ops.writeLinkPreference(rememberSystem, w)
    expect(w.writes).toEqual([])
    releaseOrca()
    await writingOrca
  })

  it("keeps the newer Remember when the older local write's own reply carries the same values", async () => {
    const { rememberSystem, releaseOrca, writingOrca } = await heldOrcaThenRememberSystem()
    releaseOrca()
    await writingOrca
    expect(ops.admitLinkPreferenceOperation(rememberSystem, 'admitted')).toBe(true)
    const w = writer()
    await ops.writeLinkPreference(rememberSystem, w)
    expect(w.writes).toEqual([REMEMBER_SYSTEM])
  })
})

describe('notice presentation failure (F3)', () => {
  it('keeps a saved write saved, without reconciling or rejecting', async () => {
    notices.throws = true
    const reconcile = vi.fn(async () => ORCA)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const op = ops.beginLinkPreferenceOperation('remember', ORCA)
    ops.admitLinkPreferenceOperation(op, 'admitted')
    await expect(ops.writeLinkPreference(op, writer({ reconcile }))).resolves.toBeUndefined()
    expect(reconcile).not.toHaveBeenCalled()
    expect(notices.shown).toEqual([{ kind: 'saved', openLinksInApp: true }])
    expect(errors).toHaveBeenCalledTimes(1)
  })

  it('does not reconcile when work after an acknowledged reply throws', async () => {
    const reconcile = vi.fn(async () => ORCA)
    const op = ops.beginLinkPreferenceOperation('remember', ORCA)
    ops.admitLinkPreferenceOperation(op, 'admitted')
    await ops.writeLinkPreference(
      op,
      writer({
        updateSettingsOrThrow: async (updates, acknowledge) => {
          acknowledge(accepted(updates))
          throw new Error('follow-up refresh failed')
        },
        reconcile
      })
    )
    expect(reconcile).not.toHaveBeenCalled()
    expect(notices.shown).toEqual([{ kind: 'saved', openLinksInApp: true }])
  })
})

describe('Remember after a rejected reply', () => {
  const rejected = (reconciled: LinkPreferenceWriter['reconcile']): LinkPreferenceWriter =>
    writer({
      updateSettingsOrThrow: async () => {
        throw new Error('reply lost')
      },
      reconcile: reconciled
    })

  async function remember(w: LinkPreferenceWriter): Promise<void> {
    const op = ops.beginLinkPreferenceOperation('remember', ORCA)
    ops.admitLinkPreferenceOperation(op, 'admitted')
    await expect(ops.writeLinkPreference(op, w)).resolves.toBeUndefined()
  }

  it('reports saved when the follow-up read shows the choice', async () => {
    await remember(rejected(async () => ORCA))
    expect(notices.shown).toEqual([{ kind: 'saved', openLinksInApp: true }])
  })

  it('reports failure when the follow-up read shows another value', async () => {
    await remember(rejected(async () => ({ openLinksInApp: false, httpLinkClickBehavior: 'ask' })))
    expect(notices.shown).toEqual([{ kind: 'failed' }])
  })

  it('reports an unknown outcome when the follow-up read is unavailable or throws', async () => {
    await remember(rejected(async () => null))
    await remember(
      rejected(async () => {
        throw new Error('read failed')
      })
    )
    expect(notices.shown).toEqual([{ kind: 'unknown' }, { kind: 'unknown' }])
  })

  it('lets a newer choice dismiss a failure notice that arriving fields leave alone', async () => {
    await remember(rejected(async () => ({ openLinksInApp: false, httpLinkClickBehavior: 'ask' })))
    expect(notices.shown).toEqual([{ kind: 'failed' }])
    ops.noteLinkFieldsArrived({ openLinksInApp: false, httpLinkClickBehavior: 'ask' })
    expect(notices.dismissed).toBe(0)
    ops.beginLinkPreferenceOperation('settings', { httpLinkClickBehavior: 'ask' })
    expect(notices.dismissed).toBe(1)
  })

  it('stays silent for Settings writes and for a superseded Remember', async () => {
    const settingsOp = ops.beginLinkPreferenceOperation('settings', {
      httpLinkClickBehavior: 'ask'
    })
    await ops.writeLinkPreference(
      settingsOp,
      rejected(async () => null)
    )
    const op = ops.beginLinkPreferenceOperation('remember', ORCA)
    ops.admitLinkPreferenceOperation(op, 'admitted')
    const pending = ops.writeLinkPreference(
      op,
      rejected(async () => null)
    )
    ops.beginLinkPreferenceOperation('settings', { httpLinkClickBehavior: 'ask' })
    await pending
    expect(notices.shown).toEqual([])
  })
})
