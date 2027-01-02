import { specPaths, type CommandSpec } from './command-spec'
import { levenshtein } from '#shared/text/edit-distance'
import { isTerminalHandle } from '#shared/terminal/terminal-handle-prefix'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'

const SUGGESTION_THRESHOLD = 3
const MAX_SUGGESTIONS = 3

// Distance 1 recovers remov→remove without suggesting deletion for move.
const DESTRUCTIVE_INTENT_THRESHOLD = 1

// Likely guesses whose real commands are too many edits away.
const COMMAND_ALTERNATIVES = new Map([
  [
    'orchestration task-show',
    ['orchestration dispatch-show --task <task_id>', 'orchestration task-list --run <run_id>']
  ],
  [
    'orchestration status',
    ['orchestration run-show --id <run_id>', 'orchestration worker-list --run <run_id>']
  ],
  [
    'orchestration run-status',
    ['orchestration run-show --id <run_id>', 'orchestration worker-list --run <run_id>']
  ],
  [
    'orchestration start',
    ['orchestration worker-start --spec <text> --worktree current --agent <agent>']
  ],
  ['terminal kill', ['terminal close --terminal <handle>']]
])

// Valid leaf commands receive an extra positional when the user meant the flag form.
const EXTRA_POSITIONAL_ALTERNATIVES = new Map([
  ['worktree rm', ['worktree rm --worktree <selector>']],
  ['worktree remove', ['worktree rm --worktree <selector>']],
  ['worktree delete', ['worktree rm --worktree <selector>']],
  ['repo show', ['repo show --repo <selector>']]
])

function extraPositionalAlternatives(commandPath: string[]): string[] {
  if (commandPath.length <= 2) {
    return []
  }
  return EXTRA_POSITIONAL_ALTERNATIVES.get(commandPath.slice(0, 2).join(' ')) ?? []
}

function finalToken(path: string[]): string {
  return path.at(-1) ?? ''
}

// Aliases join destructive verb families without admitting unrelated verbs.
function destructiveVerbFamilies(specs: CommandSpec[]): Map<string, Set<string>> {
  const families = new Map<string, Set<string>>()
  for (const spec of specs) {
    if (!spec.destructive) {
      continue
    }
    const verbs = specPaths(spec).map(finalToken)
    const family = new Set(verbs.flatMap((verb) => [...(families.get(verb) ?? [verb])]))
    for (const verb of family) {
      families.set(verb, family)
    }
  }
  return families
}

function intendsDestruction(inputToken: string, verbs: Set<string> | undefined): boolean {
  for (const verb of verbs ?? []) {
    if (
      Math.abs(inputToken.length - verb.length) <= DESTRUCTIVE_INTENT_THRESHOLD &&
      levenshtein(inputToken, verb) <= DESTRUCTIVE_INTENT_THRESHOLD
    ) {
      return true
    }
  }
  return false
}

type CommandErrorData = {
  suggestions: string[]
  nextSteps: string[]
}

function rankByDistance(scored: { label: string; distance: number }[]): string[] {
  return scored
    .filter((entry) => entry.distance > 0 && entry.distance <= SUGGESTION_THRESHOLD)
    .sort((a, b) => a.distance - b.distance || a.label.localeCompare(b.label))
    .slice(0, MAX_SUGGESTIONS)
    .map((entry) => entry.label)
}

// Match depth to avoid suggesting parent groups or unrelated commands.
export function suggestCommands(specs: CommandSpec[], commandPath: string[]): string[] {
  const input = commandPath.join(' ')
  const families = destructiveVerbFamilies(specs)
  const seen = new Set<string>()
  const scored: { label: string; distance: number }[] = []
  for (const spec of specs) {
    if (spec.hidden) {
      continue
    }
    if (
      spec.destructive &&
      !intendsDestruction(finalToken(commandPath), families.get(finalToken(spec.path)))
    ) {
      continue
    }
    const retired = new Set(spec.retiredPaths)
    for (const path of specPaths(spec)) {
      const candidate = commandPath.length === 1 ? path.slice(0, 1) : path
      if (candidate.length !== commandPath.length) {
        continue
      }
      const joined = candidate.join(' ')
      if (seen.has(joined)) {
        continue
      }
      seen.add(joined)
      if (Math.abs(input.length - joined.length) <= SUGGESTION_THRESHOLD) {
        // A typo of a retired path is answered with the command's current path.
        const label = retired.has(path)
          ? spec.path.slice(0, spec.path.length - (path.length - candidate.length)).join(' ')
          : joined
        scored.push({ label, distance: levenshtein(input, joined) })
      }
    }
  }
  return rankByDistance(scored)
}

// A positional terminal handle lands in the command path; point at the flag form instead.
function terminalFlagSuggestion(specs: CommandSpec[], commandPath: string[]): string[] {
  const handleIndex = commandPath.findIndex(isTerminalHandle)
  if (handleIndex < 1) {
    return []
  }
  const parent = commandPath.slice(0, handleIndex).join(' ')
  const spec = specs.find(
    (candidate) =>
      !candidate.hidden && specPaths(candidate).some((path) => path.join(' ') === parent)
  )
  return spec?.allowedFlags.includes('terminal') && spec.identityFlagRoles?.terminal !== 'caller'
    ? [`${parent} --terminal <handle>`]
    : []
}

export function unknownCommandData(specs: CommandSpec[], commandPath: string[]): CommandErrorData {
  const suggestions = [
    ...(COMMAND_ALTERNATIVES.get(commandPath.slice(0, 2).join(' ')) ?? []),
    ...extraPositionalAlternatives(commandPath),
    ...terminalFlagSuggestion(specs, commandPath),
    ...suggestCommands(specs, commandPath)
  ].slice(0, MAX_SUGGESTIONS)
  const command = resolveInvokedCliCommand()
  const nextSteps = suggestions.length
    ? [`Did you mean: ${suggestions.map((path) => `${command} ${path}`).join(', ')}`]
    : []
  return { suggestions, nextSteps }
}

type FlagErrorData = {
  validFlags: string[]
  suggestions: string[]
  nextSteps: string[]
}

// Recover renamed flags only when the typed flag is rejected and its synonym is accepted.
const FLAG_SYNONYMS: Readonly<Record<string, string>> = {
  from: 'terminal',
  lines: 'limit',
  title: 'task-title'
}

function suggestFlags(flag: string, validFlags: string[]): string[] {
  const synonym = FLAG_SYNONYMS[flag]
  const scored: { label: string; distance: number }[] = []
  for (const candidate of validFlags) {
    if (Math.abs(flag.length - candidate.length) <= SUGGESTION_THRESHOLD) {
      const distance = levenshtein(flag, candidate)
      // Rewriting the whole typed word is not a typo.
      if (distance < flag.length || candidate.startsWith(flag)) {
        scored.push({ label: candidate, distance })
      }
    }
  }
  const ranked = rankByDistance(scored)
  return synonym && validFlags.includes(synonym)
    ? [synonym, ...ranked.filter((name) => name !== synonym)].slice(0, MAX_SUGGESTIONS)
    : ranked
}

// Flags borrowed from sibling commands can be closer in spelling to unrelated switches.
const FLAG_ALTERNATIVES = new Map([
  ['repo list --on', 'environment'],
  ['worktree ps --on', 'environment'],
  ['bot item done --comment', 'note'],
  ['orchestration run-show --run', 'id'],
  ['orchestration run-use --run', 'id'],
  ['orchestration worker-show --task', 'dispatch'],
  ['orchestration worker-show --run', 'dispatch'],
  ['orchestration worker-read --task', 'dispatch'],
  ['orchestration worker-read --run', 'dispatch'],
  ['automations runs --automation', 'id'],
  ['automations show --automation', 'id'],
  ['automations run --automation', 'id']
])

export function unknownFlagData(
  flag: string,
  validFlags: string[],
  command: string
): FlagErrorData {
  const sortedValid = [...validFlags].sort((a, b) => a.localeCompare(b))
  const alternative = FLAG_ALTERNATIVES.get(`${command} --${flag}`)
  const suggestions =
    alternative && validFlags.includes(alternative)
      ? [alternative]
      : suggestFlags(flag, sortedValid)
  const nextSteps: string[] = []
  if (suggestions.length > 0) {
    nextSteps.push(`Did you mean: ${suggestions.map((name) => `--${name}`).join(', ')}`)
  }
  nextSteps.push(`Valid flags: ${sortedValid.map((name) => `--${name}`).join(', ')}`)
  return { validFlags: sortedValid, suggestions, nextSteps }
}
