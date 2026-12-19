import type {
  BundledSkillPlan,
  BundledSkillPlanEntry
} from '../../../../../shared/skills/bundled/bundled-skill-plan'
import {
  holdsCurrentBundledSkillCopy,
  isBundledSkillAutoUpdateOp
} from '../../../../../shared/skills/bundled/bundled-skill-summary'
import { notifyInstalledAgentSkillsChanged } from '@/hooks/skills/discovery/installed-agent-skill-discovery'
import {
  bundledSkillTargetKey,
  type BundledSkillTarget
} from '@/lib/skills/runtime/bundled-skill-target'
import { autoUpdateBundledSkillsOnTarget } from '@/runtime/skills/bundled/runtime-bundled-skills-client'
import {
  bundledSkillRegistration,
  captureSkillUpdateHost
} from '@/hooks/skills/runtime/use-bundled-skill-registration'
import { skillHostLabel } from './skill-backup-location'
import { reportPreservedEdits, reportUncertainOutcome } from './skill-update-backup-warnings'
import { getSkillUpdateRun, runAutomaticSkillUpdate } from './skill-update-run-store'

// Why per skill and observed bytes: a failed or raced update re-plans identically and must fall back to the nudge, without blocking other skills.
type Attempt = {
  key: string
  running: boolean
  holdsHost: (() => boolean) | undefined
}
const attempts = new Set<Attempt>()
// A missing marker is best effort. Retry on a new pairing or in a later session.
const unpaired = {}
let markedCopies = new WeakMap<object, Set<string>>()

// Two machines under the same saved ID can have identical paths, hashes and pending work.
function currentAttempts(liveKeys: ReadonlySet<string>): Map<string, Attempt> {
  const current = new Map<string, Attempt>()
  for (const attempt of attempts) {
    if (liveKeys.has(attempt.key) && (attempt.holdsHost?.() ?? true)) {
      current.set(attempt.key, attempt)
    } else if (!attempt.running) {
      attempts.delete(attempt)
    }
  }
  return current
}

function attemptKey(targetKey: string, entry: BundledSkillPlanEntry): string | null {
  const ops = entry.ops.filter(isBundledSkillAutoUpdateOp)
  if (ops.length === 0) {
    return null
  }
  const observed = ops.map((op) => [op.path, op.observed])
  return `${targetKey}:${entry.name}@${entry.digest}:${JSON.stringify(observed)}`
}

/**
 * Silently updates each skill's hash-verified Orca copies, at most once per observed state.
 * Returns the skills a running update owns, so the nudge asks only about the rest.
 */
export function autoUpdateUnmodifiedSkills(
  target: BundledSkillTarget,
  plan: BundledSkillPlan
): ReadonlySet<string> {
  const owned = new Set<string>()
  if (plan.scope !== 'global') {
    return owned
  }
  const targetKey = bundledSkillTargetKey(target)
  // A manual update or its unacknowledged result owns the target; the nudge covers the rest meanwhile.
  const canStart = getSkillUpdateRun(targetKey).state === 'idle'
  const entries = plan.skills.map((entry) => ({ entry, key: attemptKey(targetKey, entry) }))
  const current = currentAttempts(new Set(entries.flatMap(({ key }) => (key ? [key] : []))))
  const holdsHost = captureSkillUpdateHost(target)
  const started: string[] = []
  const pending: Attempt[] = []
  for (const { entry, key } of entries) {
    if (!key) {
      continue
    }
    const attempt = current.get(key)
    if (attempt?.running) {
      owned.add(entry.name)
    } else if (!attempt && canStart) {
      const next = { key, running: true, holdsHost }
      attempts.add(next)
      pending.push(next)
      started.push(entry.name)
      owned.add(entry.name)
    }
  }
  // Why: a copy already at this build's digest plans keep-only, so no update ever runs to mark it.
  // Asked when no update starts, as a record-only call that can never write a skill.
  const recordOnly = started.length === 0
  const registration = bundledSkillRegistration(target) ?? unpaired
  const marked = markedCopies.get(registration) ?? new Set<string>()
  const marking =
    canStart && recordOnly
      ? entries.flatMap(({ entry, key }) => {
          const mark = `${targetKey}:${entry.name}@${entry.digest}`
          return !key && !marked.has(mark) && holdsCurrentBundledSkillCopy(entry)
            ? [{ name: entry.name, mark }]
            : []
        })
      : []
  const names = recordOnly ? marking.map(({ name }) => name) : started
  if (names.length > 0) {
    // The host re-plans under its locks and re-checks each location right before writing.
    const hostLabel = skillHostLabel(target)
    void runAutomaticSkillUpdate(target, names, () => {
      if (recordOnly) {
        markedCopies.set(registration, marked)
        for (const { mark } of marking) {
          marked.add(mark)
        }
      }
      return autoUpdateBundledSkillsOnTarget(target, names, { recordOnly })
    })
      .then(
        (ran) => {
          if (!ran) {
            // The pairing changed before dispatch. No machine has attempted these updates.
            for (const attempt of pending) {
              attempts.delete(attempt)
            }
            return
          }
          reportPreservedEdits(ran.value, target.kind === 'environment' ? hostLabel : undefined)
        },
        // Settling the keys below means the same state is never retried; the nudge takes over.
        // A record-only call writes no skill, so its failure has nothing to warn about.
        () => {
          if (!recordOnly) {
            reportUncertainOutcome(hostLabel, plan.homeDirectory)
          }
        }
      )
      .catch(() => undefined)
      .finally(() => {
        for (const attempt of pending) {
          attempt.running = false
        }
        // Markers never change this build's own plan, so only an update needs a re-plan.
        if (!recordOnly) {
          notifyInstalledAgentSkillsChanged()
        }
      })
  }
  return owned
}

/** @internal - tests need a clean module between cases. */
export function _resetSkillFreshnessAutoUpdate(): void {
  attempts.clear()
  markedCopies = new WeakMap()
}

/** @internal - lets tests prove the attempt map stays bounded. */
export function _skillFreshnessAutoUpdateAttemptCount(): number {
  return attempts.size
}
