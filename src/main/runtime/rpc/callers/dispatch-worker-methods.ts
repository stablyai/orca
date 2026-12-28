type DispatchWorkerMethod = {
  /** The params a worker may write, besides its caller's. Any other is refused by name. */
  takes: readonly string[]
  /** Where the method reads its caller: filled in from the Dispatch. */
  caller?: { handle: string; pane?: string }
  /** Still answered once the Dispatch has closed: it only reads what was recorded. */
  afterClose?: true
}

/** All a worker's own credential may call: a method or param added later is refused until it is listed here. */
export const DISPATCH_WORKER_METHODS: ReadonlyMap<string, DispatchWorkerMethod> = new Map<
  string,
  DispatchWorkerMethod
>([
  ['status.get', { takes: ['probe'], afterClose: true }],
  ['orchestration.requestShow', { takes: ['request'], afterClose: true }],
  [
    'orchestration.send',
    {
      takes: ['type', 'subject', 'body', 'payload', 'waitForLifecycleSettlement', 'devMode'],
      caller: { handle: 'from', pane: 'senderPaneKey' }
    }
  ],
  [
    'orchestration.ask',
    {
      takes: [
        'question',
        'options',
        'wait',
        'compatibilityCliCommand',
        'compatibilityWindowsCommand'
      ],
      caller: { handle: 'from' }
    }
  ],
  ['orchestration.reply', { takes: ['id', 'body'], caller: { handle: 'from' } }],
  [
    'orchestration.check',
    {
      takes: ['dispatch', 'unread', 'peek', 'all', 'types', 'compatibilityCliCommand'],
      caller: { handle: 'terminal', pane: 'terminalPaneKey' }
    }
  ],
  [
    'orchestration.taskUpdate',
    {
      takes: ['id', 'note'],
      caller: { handle: 'callerTerminalHandle', pane: 'senderPaneKey' }
    }
  ]
])

/** Where the CLI says who is calling. The credential decides that; a name not its worker's only gets the call refused. */
export const DISPATCH_WORKER_CALLER_PARAMS: ReadonlySet<string> = new Set(
  [...DISPATCH_WORKER_METHODS.values()].flatMap(({ caller }) => Object.values(caller ?? {}))
)
