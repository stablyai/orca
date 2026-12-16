import { containsSecretLike } from '../../shared/crash-reporting/crash-report-redaction'
import { localBotHomeFilesystem } from './bot-home'

export const SECTION_START = '<!-- Orca learned owner guidance -->'
export const SECTION_END = '<!-- End Orca learned owner guidance -->'
const MAX_GUIDANCE = 8
const MAX_GUIDANCE_CHARS = 240

export type ClosedChatGuidanceProposal = {
  guidance: string[]
  replacements: { from: string; to: string }[]
}

function validGuidanceLine(item: unknown): string | null {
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
  return normalized.length > 0 ? normalized : null
}

export function guidanceFromReply(reply: string): ClosedChatGuidanceProposal | null {
  try {
    const value: unknown = JSON.parse(reply.trim())
    if (!value || typeof value !== 'object' || !('guidance' in value)) {
      return null
    }
    const guidance: unknown = value.guidance
    const replacementsValue: unknown = 'replacements' in value ? value.replacements : []
    if (
      !Array.isArray(guidance) ||
      !Array.isArray(replacementsValue) ||
      guidance.length + replacementsValue.length > MAX_GUIDANCE
    ) {
      return null
    }
    const acceptedGuidance: string[] = []
    for (const item of guidance) {
      const normalized = validGuidanceLine(item)
      if (normalized === null) {
        return null
      }
      if (
        normalized.length > 0 &&
        !acceptedGuidance.some(
          (line) => line.toLocaleLowerCase() === normalized.toLocaleLowerCase()
        )
      ) {
        acceptedGuidance.push(normalized)
      }
    }
    const acceptedReplacements: ClosedChatGuidanceProposal['replacements'] = []
    for (const entry of replacementsValue) {
      if (!entry || typeof entry !== 'object' || !('from' in entry) || !('to' in entry)) {
        return null
      }
      const from = validGuidanceLine(entry.from)
      const to = validGuidanceLine(entry.to)
      if (
        from === null ||
        to === null ||
        from === to ||
        acceptedReplacements.some((replacement) => replacement.from === from)
      ) {
        return null
      }
      acceptedReplacements.push({ from, to })
    }
    return { guidance: acceptedGuidance, replacements: acceptedReplacements }
  } catch {
    return null
  }
}

/** Changes only the managed section and retries when a manual edit wins the write race. */
export async function applyClosedChatGuidance(
  path: string,
  proposal: ClosedChatGuidanceProposal,
  fs = localBotHomeFilesystem
): Promise<boolean> {
  if (proposal.guidance.length === 0 && proposal.replacements.length === 0) {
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
            .flatMap((line) => (line.startsWith('- ') ? [line.slice(2)] : []))
    const replacements = new Map(proposal.replacements.map(({ from, to }) => [from, to]))
    const replaced = prior.map((line) => replacements.get(line) ?? line)
    const merged: string[] = []
    for (const line of [...replaced, ...proposal.guidance]) {
      if (!merged.some((existing) => existing.toLocaleLowerCase() === line.toLocaleLowerCase())) {
        merged.push(line)
      }
    }
    if (merged.length === prior.length && merged.every((line, index) => line === prior[index])) {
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
