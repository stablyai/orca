/** What an open that listed no models can weigh: this launch's own log and process. */
export type AcpOpenModelListContext = {
  args: readonly string[]
  cwd: string
  env: Readonly<Record<string, string>>
  pid?: number
  launchedAtMs?: number
  signal?: AbortSignal
}

/** `transient`: a fresh process may list models; `null` keeps the empty list final. */
export type AcpEmptyModelListClassifier = (
  context: AcpOpenModelListContext
) => Promise<'transient' | null>
