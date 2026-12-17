import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { findCopilotSessionTranscript } from './copilot-transcript-import'

/** 保存済みセッションが最後に切り替えたモデル。ACP は Free プランでモデルを報告しないため記録から読む */
export async function readCopilotSessionModel(input: {
  accountHomePath: string
  sessionId: string
}): Promise<string | undefined> {
  const transcript = await findCopilotSessionTranscript(
    join(input.accountHomePath, 'session-state'),
    input.sessionId
  )
  if (!transcript) {
    return undefined
  }
  return lastCopilotModelChange(await readFile(transcript, 'utf8'))
}

export function lastCopilotModelChange(events: string): string | undefined {
  const lines = events.split('\n')
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]
    if (!line.includes('"session.model_change"')) {
      continue
    }
    try {
      const event: unknown = JSON.parse(line)
      const data = isRecord(event) && event.type === 'session.model_change' ? event.data : null
      if (isRecord(data) && typeof data.newModel === 'string') {
        return data.newModel
      }
    } catch {
      // 書き込み途中の行は飛ばして一つ前の変更を探す
    }
  }
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
