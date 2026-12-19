import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'

// A fresh agent reads this as part of its Task; enough for the thread, not the whole history.
const REPLAY_MAX_CHARS = 24_000
const MESSAGE_MAX_CHARS = 2_000

type ReplayLine = { role: 'user' | 'assistant'; text: string }

/**
 * The conversation so far, as plain lines, for a fresh agent when the archived one cannot resume
 * natively. Reads Claude transcripts (`message.content`) and Codex rollouts (`payload.content`);
 * tool calls and results are left out, the work itself is in the restored worktree.
 */
export async function transcriptReplay(transcriptPath: string): Promise<string> {
  const raw = await readFile(transcriptPath, 'utf8').catch(() => '')
  const lines = raw.split('\n').flatMap((line) => {
    const parsed = parseLine(line)
    return parsed ? [parsed] : []
  })
  const kept: string[] = []
  let size = 0
  for (const line of lines.toReversed()) {
    const text =
      line.text.length > MESSAGE_MAX_CHARS ? `${line.text.slice(0, MESSAGE_MAX_CHARS)}…` : line.text
    const entry = `${line.role === 'user' ? 'User' : 'You'}: ${text}`
    if (size + entry.length > REPLAY_MAX_CHARS) {
      break
    }
    kept.push(entry)
    size += entry.length
  }
  return kept.toReversed().join('\n\n')
}

const ContentPart = lazyZodSchema(() => z.object({ type: z.string(), text: z.string().optional() }))
// Claude keeps a turn under `message`, Codex under `payload`.
const TranscriptLine = lazyZodSchema(() => {
  const holder = z.object({
    role: z.string().optional(),
    content: z.union([z.string(), z.array(z.unknown())]).optional()
  })
  return z.object({ message: holder.optional(), payload: holder.optional() })
})

function parseLine(line: string): ReplayLine | null {
  if (!line.trim()) {
    return null
  }
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    return null
  }
  const parsed = TranscriptLine.safeParse(value)
  const holder = parsed.success ? (parsed.data.message ?? parsed.data.payload) : undefined
  const role = holder?.role
  if (role !== 'user' && role !== 'assistant') {
    return null
  }
  const text = contentText(holder?.content).trim()
  return text ? { role, text } : null
}

function contentText(content: string | unknown[] | undefined): string {
  if (typeof content === 'string') {
    return content
  }
  return (content ?? [])
    .map((part) => {
      const parsed = ContentPart.safeParse(part)
      return parsed.success &&
        ['text', 'input_text', 'output_text'].includes(parsed.data.type) &&
        parsed.data.text
        ? parsed.data.text
        : ''
    })
    .filter(Boolean)
    .join('\n')
}
