import { z } from 'zod'
import type { EvaluatedRequirement, EvaluationAnswer, RequirementVerdict } from '../contracts'
import { redactSecrets } from '../redaction'
import { stripControls } from '../tickets/access'
import { parseSaidJson } from '../triage/headless-claude'

const MAX_REQUIREMENTS = 50

const clipped = (max: number) =>
  z.string().transform((value) => redactSecrets(stripControls(value)).trim().slice(0, max))
const required = (max: number) => clipped(max).pipe(z.string().min(1))

/** Anything else the model adds, such as a score of its own, is dropped. */
const answerSchema = z.object({
  requirements: z
    .array(
      z.object({
        requirement: required(500),
        verdict: z.enum(['met', 'partly', 'not-met', 'cannot-tell']),
        evidence: clipped(400).default('')
      })
    )
    .max(MAX_REQUIREMENTS),
  summary: required(600)
})

/** Throws when the agent said anything but the agreed answer. */
export const parseAnswer = (said: string): EvaluationAnswer => parseSaidJson(said, answerSchema)

const POINTS: Record<RequirementVerdict, number | null> = {
  met: 1,
  partly: 0.5,
  'not-met': 0,
  'cannot-tell': null
}

/** The average over the requirements that could be told, or null when there are none. */
export function scoreOf(requirements: readonly EvaluatedRequirement[]): number | null {
  const points = requirements
    .map(({ verdict }) => POINTS[verdict])
    .filter((value) => value !== null)
  return points.length > 0 ? points.reduce((sum, value) => sum + value, 0) / points.length : null
}
