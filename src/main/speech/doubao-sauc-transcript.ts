import type { SttEventSink } from './stt-service'

export type DoubaoSaucTranscriptResult = {
  isLastPackage: boolean
  error?: string
}

export class DoubaoSaucTranscript {
  private readonly finalized = new Set<string>()
  private partial = ''

  constructor(private readonly sink: SttEventSink) {}

  consume(payload: unknown): DoubaoSaucTranscriptResult {
    const root = objectValue(payload)
    const nested = objectValue(root?.payload_msg)
    const resultValue = nested?.result ?? root?.result
    const results = Array.isArray(resultValue) ? resultValue : [resultValue]
    const code = root?.code ?? nested?.code
    if (code !== undefined && Number(code) !== 0) {
      return {
        isLastPackage: false,
        error: `Doubao transcription failed (${String(code)}): ${stringValue(root?.message ?? nested?.message)}`
      }
    }
    const utterances = results.flatMap((value) => {
      const result = objectValue(value)
      return Array.isArray(result?.utterances) ? result.utterances : []
    })
    let active: { utterance: Record<string, unknown>; index: number } | null = null
    for (let index = 0; index < utterances.length; index += 1) {
      const utterance = objectValue(utterances[index])
      const text = stringValue(utterance?.text).trim()
      if (!utterance || !text) {
        continue
      }
      if (utterance.definite === true) {
        this.commitUtterance(utterance, index, text)
      } else {
        active = { utterance, index }
      }
    }
    const activeText = active ? stringValue(active.utterance.text).trim() : ''
    if (activeText !== this.partial) {
      this.partial = activeText
      this.sink({ type: 'partial', text: activeText })
    }

    const isLastPackage = root?.is_last_package === true || nested?.is_last_package === true
    if (isLastPackage && active && activeText) {
      this.commitUtterance(active.utterance, active.index, activeText)
    }
    return { isLastPackage }
  }

  clearPartial(): void {
    if (this.partial) {
      this.partial = ''
      this.sink({ type: 'partial', text: '' })
    }
  }

  private commitUtterance(utterance: Record<string, unknown>, index: number, text: string): void {
    const start = utterance.start_time
    const end = utterance.end_time
    const key =
      start !== undefined || end !== undefined
        ? [String(start), String(end)].join(String.fromCharCode(0))
        : String(index)
    if (this.finalized.has(key)) {
      return
    }
    this.finalized.add(key)
    this.sink({ type: 'final', text })
  }
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}
