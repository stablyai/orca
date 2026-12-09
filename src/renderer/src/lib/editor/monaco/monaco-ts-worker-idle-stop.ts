// Monaco's TS WorkerManager has no idle stop, so one viewed .ts file kept a ~40 MB worker alive for the session.
export const TS_WORKER_IDLE_STOP_MS = 60_000

const TS_LANGUAGE_IDS = new Set(['typescript', 'javascript'])

type Disposable = { dispose(): void }
type Model = {
  getLanguageId(): string
  isAttachedToEditor(): boolean
  onDidChangeAttached(listener: () => void): Disposable
}
type ModelEvent<Event> = (listener: (event: Event) => void) => Disposable
type LanguageDefaults<Options> = {
  getCompilerOptions(): Options
  setCompilerOptions(options: Options): void
}
/** The slice of the monaco namespace this reads; the real namespace satisfies it structurally. */
export type MonacoTsWorkerHost<Options> = {
  editor: {
    getModels(): readonly Model[]
    onDidCreateModel: ModelEvent<Model>
    onWillDisposeModel: ModelEvent<Model>
    onDidChangeModelLanguage: ModelEvent<{ model: Model; oldLanguage: string }>
  }
  typescript: {
    typescriptDefaults: LanguageDefaults<Options>
    javascriptDefaults: LanguageDefaults<Options>
  }
}

export function installMonacoTsWorkerIdleStop<Options>(
  monaco: MonacoTsWorkerHost<Options>,
  delayMs = TS_WORKER_IDLE_STOP_MS
): () => void {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const attachedListeners = new Map<Model, Disposable>()

  const clearTimer = (languageId: string): void => {
    const timer = timers.get(languageId)
    if (timer !== undefined) {
      clearTimeout(timer)
      timers.delete(languageId)
    }
  }

  const schedule = (languageId: string): void => {
    clearTimer(languageId)
    timers.set(
      languageId,
      setTimeout(() => {
        timers.delete(languageId)
        // Parked editors keep their ITextModel (keepCurrentModel) for undo history, so only attached models need a live worker.
        if (
          monaco.editor
            .getModels()
            .some((model) => model.getLanguageId() === languageId && model.isAttachedToEditor())
        ) {
          return
        }
        const defaults =
          languageId === 'typescript'
            ? monaco.typescript.typescriptDefaults
            : monaco.typescript.javascriptDefaults
        // Each language owns its worker; resetting options releases only the idle one.
        defaults.setCompilerOptions(defaults.getCompilerOptions())
      }, delayMs)
    )
  }

  const watchModel = (model: Model): void => {
    if (attachedListeners.has(model)) {
      return
    }
    attachedListeners.set(
      model,
      model.onDidChangeAttached(() => {
        const languageId = model.getLanguageId()
        if (!TS_LANGUAGE_IDS.has(languageId)) {
          return
        }
        if (model.isAttachedToEditor()) {
          clearTimer(languageId)
        } else {
          schedule(languageId)
        }
      })
    )
  }

  const unwatchModel = (model: Model): void => {
    const listener = attachedListeners.get(model)
    if (!listener) {
      return
    }
    attachedListeners.delete(model)
    listener.dispose()
  }

  for (const model of monaco.editor.getModels()) {
    watchModel(model)
  }

  const subscriptions = [
    monaco.editor.onDidCreateModel(watchModel),
    monaco.editor.onWillDisposeModel((model) => {
      unwatchModel(model)
      const languageId = model.getLanguageId()
      if (TS_LANGUAGE_IDS.has(languageId)) {
        schedule(languageId)
      }
    }),
    monaco.editor.onDidChangeModelLanguage(({ model, oldLanguage }) => {
      const nextLanguage = model.getLanguageId()
      if (TS_LANGUAGE_IDS.has(oldLanguage) && oldLanguage !== nextLanguage) {
        schedule(oldLanguage)
      }
      if (TS_LANGUAGE_IDS.has(nextLanguage) && model.isAttachedToEditor()) {
        clearTimer(nextLanguage)
      }
    })
  ]
  return () => {
    for (const timer of timers.values()) {
      clearTimeout(timer)
    }
    timers.clear()
    for (const listener of attachedListeners.values()) {
      listener.dispose()
    }
    attachedListeners.clear()
    for (const subscription of subscriptions) {
      subscription.dispose()
    }
  }
}
