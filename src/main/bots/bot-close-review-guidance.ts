import { containsSecretLike } from '../../shared/crash-reporting/crash-report-redaction'
import { localBotHomeFilesystem } from './bot-home'

export const SECTION_START = '<!-- Orca learned owner guidance -->'
export const SECTION_END = '<!-- End Orca learned owner guidance -->'
const MAX_GUIDANCE = 8
const MAX_GUIDANCE_CHARS = 240

export function guidanceFromReply(reply: string): string[] | null {
  try {
    const value: unknown = JSON.parse(reply.trim())
    if (!value || typeof value !== 'object' || !('guidance' in value)) {
      return null
    }
    const guidance: unknown = value.guidance
    if (!Array.isArray(guidance) || guidance.length > MAX_GUIDANCE) {
      return null
    }
    const accepted: string[] = []
    for (const item of guidance) {
      if (
        typeof item !== 'string' ||
        item.length === 0 ||
        item.length > MAX_GUIDANCE_CHARS ||
        /[\r\n\t]/.test(item) ||
        item.includes(SECTION_START) ||
        item.includes(SECTION_END) ||
        containsSecretLike(item) ||
        /\b(?:\d{3}[- .]?){2,}\d{4}\b|\b\S+@\S+\.\S+\b/.test(item)
      ) {
        return null
      }
      const normalized = item.replace(/\s+/g, ' ').trim()
      if (
        normalized.length > 0 &&
        !accepted.some((line) => line.toLocaleLowerCase() === normalized.toLocaleLowerCase())
      ) {
        accepted.push(normalized)
      }
    }
    return accepted
  } catch {
    return null
  }
}

/** Appends only inside Orca's managed section and retries when a manual edit wins the write race. */
export async function applyClosedChatGuidance(
  path: string,
  additions: readonly string[],
  fs = localBotHomeFilesystem
): Promise<boolean> {
  if (additions.length === 0) {
    return false
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await fs.readText(path)
    if (current === null) {
      throw new Error('SOUL.md unreadable')
    }
    const start = current.indexOf(SECTION_START)
    const sectionEnd = start === -1 ? -1 : current.indexOf(SECTION_END, start)
    if (start !== -1 && sectionEnd < 0) {
      throw new Error('SOUL.md learned guidance section is malformed')
    }
    const prior =
      start === -1
        ? []
        : current
            .slice(start + SECTION_START.length, sectionEnd)
            .split('\n')
            .flatMap((line) => (line.startsWith('- ') ? [line.slice(2).trim()] : []))
    const merged = [...prior]
    for (const addition of additions) {
      if (!merged.some((line) => line.toLocaleLowerCase() === addition.toLocaleLowerCase())) {
        merged.push(addition)
      }
    }
    if (merged.length === prior.length) {
      return false
    }
    const block = `${SECTION_START}\n${merged.map((line) => `- ${line}`).join('\n')}\n${SECTION_END}`
    const next =
      start === -1
        ? `${current.trimEnd()}\n\n${block}\n`
        : `${current.slice(0, start)}${block}${current.slice(sectionEnd + SECTION_END.length)}`
    if (await fs.replaceText(path, current, next)) {
      return true
    }
  }
  throw new Error('SOUL.md changed during close review')
}
