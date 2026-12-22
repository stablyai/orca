import {
  BRIDGE_SPEECH_FAILURES,
  speechParamsSchema,
  type BridgeSpeechFailure,
  type BridgeSpeechRead,
  type DictationEnginePreference
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-speech-verbs'

// The shell side of native.speech.act. The recognizer itself lives in the native audio module; this keeps its events between the page's polls.

export type NativeSpeechEngine = {
  // Both take the phone's Language choice; the engine turns it into a locale, following the phone's own language by default.
  readonly availability: (language: string) => Promise<{
    status: 'ready' | 'needs-download' | 'unsupported'
    locale: string | null
  }>
  readonly start: (
    language: string
  ) => Promise<{ started: true; locale: string } | { started: false; reason: string }>
  readonly finish: () => Promise<string>
  readonly cancel: () => void
  readonly readPreference: () => Promise<DictationEnginePreference>
  // The phone's Language choice for dictation: a language code, or 'phone' to follow the phone's own language.
  readonly readLanguage: () => Promise<string>
  readonly onText: (handler: (text: Omit<BridgeSpeechRead, 'failure'>) => void) => void
  readonly onError: (handler: (code: string) => void) => void
}

type NativeSpeechServer = {
  readonly serve: (params: unknown) => Promise<unknown>
  // This phone promises audio never reaches the computer; only a page whose recognizer is armed may open the mic. Older pages stream to the computer and are refused.
  readonly mayCapture: () => Promise<boolean>
  readonly dispose: () => void
}

// armed: native's start resolved. Text before then may be a cancelled session's last words, so it's dropped;
// an error then is kept, because a recognizer that died while starting must not leave the page recording into nothing.
type Session = {
  text: Omit<BridgeSpeechRead, 'failure'>
  failure: BridgeSpeechFailure | null
  armed: boolean
}

// The recognizer is one per phone, so its live session is per engine; each server holds only its own.
type EngineState = { live: Session | null }

const engineStates = new WeakMap<NativeSpeechEngine, EngineState>()

// A slow speech service is not an unsupported phone: callers ask again rather than remember it.
export function isSpeechBusyError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'busy'
}

// A newer engine's code the shipped page does not know still means "use the computer".
function failureOf(code: string): BridgeSpeechFailure {
  return BRIDGE_SPEECH_FAILURES.find((known) => known === code) ?? 'failed'
}

function engineState(engine: NativeSpeechEngine): EngineState {
  const known = engineStates.get(engine)
  if (known !== undefined) {
    return known
  }
  const state: EngineState = { live: null }
  engineStates.set(engine, state)
  // Subscribed once per engine for the app's life, so no page session can miss or double an event.
  engine.onText((text) => {
    if (state.live?.armed === true && text.revision > state.live.text.revision) {
      state.live.text = text
    }
  })
  engine.onError((code) => {
    if (state.live !== null) {
      state.live.failure ??= failureOf(code)
    }
  })
  return state
}

export function createNativeSpeechServer(engine: NativeSpeechEngine): NativeSpeechServer {
  const shared = engineState(engine)
  let session: Session | null = null

  // Another page's start takes the recognizer; this session is then over.
  function owned(): Session | null {
    return session !== null && session === shared.live ? session : null
  }

  function endSession(): void {
    if (owned() !== null) {
      shared.live = null
      engine.cancel()
    }
    session = null
  }

  async function status(): Promise<unknown> {
    const preference = await engine.readPreference()
    // Waiting for phone model discovery can outlast the entire press before the mic opens.
    if (preference === 'computer') {
      return { status: 'unsupported', locale: null, preference }
    }
    // A slow service is reported as busy, never unsupported, so the page asks again on its next dictation.
    const available = await engine
      .readLanguage()
      .then((language) => engine.availability(language))
      .catch((error: unknown) => (isSpeechBusyError(error) ? ('busy' as const) : null))
    if (available === 'busy' || available === null) {
      return { status: available ?? 'unsupported', locale: null, preference }
    }
    return { status: available.status, locale: available.locale, preference }
  }

  async function start(): Promise<unknown> {
    endSession()
    // Claim before the await so a cancel or another page's start meanwhile is seen; events count only once native's start resolves.
    const claimed: Session = {
      text: { revision: 0, committed: '', tentative: '' },
      failure: null,
      armed: false
    }
    session = claimed
    shared.live = claimed
    const started = await engine
      .readLanguage()
      .then((language) =>
        // A cancel or another start while the language was read must not arm the recognizer at all.
        session === claimed && shared.live === claimed
          ? engine.start(language)
          : { started: false as const, reason: 'busy' }
      )
      .catch(() => ({ started: false as const, reason: 'failed' }))
    const kept = session === claimed && shared.live === claimed
    // Cancelled while arming: stop what native armed, unless another page's start already replaced it.
    if (started.started && !kept && (shared.live === null || shared.live === claimed)) {
      engine.cancel()
    }
    if (!started.started || !kept) {
      if (shared.live === claimed) {
        shared.live = null
      }
      if (session === claimed) {
        session = null
      }
      return {
        started: false,
        locale: null,
        reason: started.started ? 'busy' : failureOf(started.reason)
      }
    }
    claimed.armed = true
    return { started: true, locale: started.locale, reason: null }
  }

  function read(): unknown {
    const live = owned()
    // No session here means it was lost or taken; the page falls back to the computer.
    if (live === null) {
      return { revision: 0, committed: '', tentative: '', failure: 'failed' }
    }
    return { ...live.text, failure: live.failure }
  }

  async function finish(): Promise<unknown> {
    const live = owned()
    // Before native's start resolves, native's recognizer may still be another page's, so this claim must not finish it.
    if (live === null || !live.armed) {
      return { text: null, failure: 'failed' }
    }
    try {
      const text = await engine.finish()
      return live.failure === null ? { text, failure: null } : { text: null, failure: live.failure }
    } catch {
      return { text: null, failure: live.failure ?? 'failed' }
    } finally {
      if (shared.live === live) {
        shared.live = null
      }
      if (session === live) {
        session = null
      }
    }
  }

  return {
    serve: async (params) => {
      const call = speechParamsSchema.parse(params)
      switch (call.action) {
        case 'status':
          return status()
        case 'start':
          return start()
        case 'read':
          return read()
        case 'finish':
          return finish()
        case 'cancel':
          endSession()
          return {}
      }
    },
    mayCapture: async () => owned() !== null || (await engine.readPreference()) !== 'phone',
    dispose: endSession
  }
}
