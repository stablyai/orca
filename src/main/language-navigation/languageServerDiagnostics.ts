import { languageDiagnosticSchema } from '../../shared/language-navigation/language-navigation-contract'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { asLanguageServerRecord, type LanguageServerStdioConnection } from './lsp-stdio-connection'

const MAX_DIAGNOSTICS = 1_000

function normalizeDiagnostics(value: unknown) {
  return Array.isArray(value)
    ? value.slice(0, MAX_DIAGNOSTICS).flatMap((item: unknown) => {
        const parsed = languageDiagnosticSchema.safeParse(item)
        return parsed.success ? [parsed.data] : []
      })
    : []
}

type DiagnosticItems = ReturnType<typeof normalizeDiagnostics>

export async function pullLanguageDiagnostics(
  connection: LanguageServerStdioConnection,
  uri: string,
  identifier: unknown,
  timeoutMs: number,
  signal: AbortSignal
): Promise<DiagnosticItems> {
  const report = asLanguageServerRecord(
    await connection.request(
      'textDocument/diagnostic',
      {
        textDocument: { uri },
        ...(typeof identifier === 'string' ? { identifier } : {})
      },
      timeoutMs,
      signal
    )
  )
  if (report?.kind !== 'full' || !Array.isArray(report.items)) {
    throw new Error('Language server did not return a full diagnostic report')
  }
  return normalizeDiagnostics(report.items)
}

export class PublishedLanguageDiagnostics {
  private readonly reports = new Map<
    string,
    {
      version: number
      opening: boolean
      items?: DiagnosticItems
      promise: Promise<DiagnosticItems>
      resolve: (items: DiagnosticItems) => void
    }
  >()

  expect(uri: string, version: number, opening: boolean): void {
    const { promise, resolve } = Promise.withResolvers<DiagnosticItems>()
    this.reports.set(uri, { version, opening, promise, resolve })
  }

  close(uri: string): void {
    this.reports.delete(uri)
  }

  receive(method: string, params: unknown): void {
    if (method !== 'textDocument/publishDiagnostics') {
      return
    }
    const published = asLanguageServerRecord(params)
    const report = typeof published?.uri === 'string' ? this.reports.get(published.uri) : undefined
    // Oxlint omits the version on didOpen and includes it on didChange.
    if (
      report &&
      (published?.version === report.version ||
        (report.opening && published?.version === undefined))
    ) {
      report.items = normalizeDiagnostics(published?.diagnostics)
      report.resolve(report.items)
    }
  }

  wait(uri: string, signal: AbortSignal): Promise<DiagnosticItems | undefined> {
    const report = this.reports.get(uri)
    if (report?.items) {
      return Promise.resolve(report.items)
    }
    if (!report) {
      return Promise.reject(new Error('Language server has no diagnostic report for this document'))
    }
    return waitForPromiseWithSignal(withTimeout(report.promise, 2_000, undefined), signal)
  }
}
