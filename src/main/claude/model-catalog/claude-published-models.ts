// Claude models a verified personal login can run before the installed CLI lists them.

import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import { withoutWindowSuffix } from '#shared/agent-session/options/model-catalog/model-id-label'
import { compareAppVersions } from '#shared/app-lifecycle/identity/app-version'
import { asPlainRecord } from '#shared/validation/plain-record'
import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import type { AgentModelCatalogEntry } from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import {
  knownModelRequirements,
  type AgentCliModelRequirementList
} from '../../agent-cli-update/agent-cli-model-requirements'
import {
  claudeAccountAuthOverridden,
  claudeStartupAccountOverridden
} from '../structured/startup/claude-external-auth'
import { listedModels } from '../structured/launch/claude-structured-model-catalog'
import { noteAddedModel } from '../../telemetry/added-model-first-use'
import { wireClaudeModels } from '../structured/launch/claude-structured-catalog-listing'

/** What one listing proved about its own login; saved with that listing and never copied off it. */
export type PersonalClaudeLogin = { cliVersion?: string; ownProgram?: true; disabled?: string[] }
/** Whether the listing ran the person's own install rather than Orca's copy. */
export type ClaudeListingProgram = { own: boolean }

const PERSONAL_PLAN = /^(?:claude )?(?:pro|max)(?:[ _]\d+x)?$/i

/** Undefined unless a personal plan signs straight in to Anthropic with no list of its own. */
export function personalClaudeLogin(
  listing: unknown,
  initialization: unknown,
  settings: unknown,
  env: Readonly<Record<string, string>>,
  program: ClaudeListingProgram
): PersonalClaudeLogin | undefined {
  const init = asPlainRecord(initialization)
  const plan = asPlainRecord(init?.account)?.subscriptionType
  const effective = asPlainRecord(asPlainRecord(settings)?.effective)
  if (
    typeof plan !== 'string' ||
    !PERSONAL_PLAN.test(plan.trim()) ||
    !effective ||
    ['availableModels', 'deniedModels', 'modelPicker', 'modelOverrides'].some(
      (key) => effective[key] !== undefined
    ) ||
    claudeStartupAccountOverridden(initialization, settings, null) ||
    claudeAccountAuthOverridden(env) ||
    [env, asPlainRecord(effective.env)].some((vars) => vars?.ANTHROPIC_CUSTOM_HEADERS)
  ) {
    return undefined
  }
  const version = init?.claude_code_version
  const rows = asPlainRecord(listing)?.models
  const disabled = (Array.isArray(rows) ? rows : []).map(asPlainRecord).flatMap((row) => {
    const id = row?.resolvedModel ?? row?.value
    return row?.disabled === true && typeof id === 'string' ? [id] : []
  })
  return {
    ...(typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version)
      ? { cliVersion: version }
      : {}),
    ...(program.own ? { ownProgram: true as const } : {}),
    ...(disabled.length ? { disabled } : {})
  }
}

/** `claude-opus-5-6`, a release date and window ignored; null for an alias or any other id. */
function generation(id: string): { family: string; version: string } | null {
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(withoutWindowSuffix(id))
  return match ? { family: match[1], version: `${match[2]}.${match[3] ?? 0}.0` } : null
}

/** The CLI's own rows, each newer published model directly above the one it follows. */
function withPublishedClaudeModels(
  listed: AgentSessionModelOption[],
  login: PersonalClaudeLogin,
  { models: published }: AgentCliModelRequirementList
): AgentSessionModelOption[] {
  const usable = published
    .filter(({ agent, runsFrom }) => {
      const met =
        runsFrom && login.cliVersion && compareAppVersions(login.cliVersion, runsFrom) >= 0
      return agent === 'claude' && (runsFrom === null || met)
    })
    .map((row) => ({ ...row, own: generation(row.id) }))
    .sort((a, b) => compareAppVersions(a.own?.version ?? '0.0.0', b.own?.version ?? '0.0.0'))
  // Read as the CLI would have listed it, so both kinds of row offer the same choices.
  const optionFor = ({ id, name, efforts }: (typeof usable)[number]) =>
    wireClaudeModels(
      listedModels({
        models: [
          {
            value: id,
            displayName: name,
            ...(efforts?.length ? { supportsEffort: true, supportedEffortLevels: efforts } : {})
          }
        ]
      })
    )[0]
  const runs = (row: AgentSessionModelOption) => row.resolvedModel || row.id
  const rows = listed.map((row) => {
    const match =
      row.effortsKnown === false &&
      usable.find(({ id, efforts }) => efforts?.length && id === withoutWindowSuffix(runs(row)))
    if (!match) {
      return row
    }
    const { effortsKnown: _unknown, ...known } = row
    const { efforts, chatEfforts } = optionFor(match)
    return { ...known, efforts, ...(chatEfforts ? { chatEfforts } : {}) }
  })
  for (const row of listed) {
    noteAddedModel(runs(row), false)
  }
  for (const model of usable) {
    const { own, family, section } = model
    if (
      !own ||
      own.family !== family ||
      login.disabled?.some((id) => [model.id, family].includes(baseId(id)))
    ) {
      continue
    }
    const inFamily = rows.filter((row) => generation(runs(row))?.family === family)
    // An alias that doesn't say what it runs may already be this model.
    const ambiguous = rows.some((row) => withoutWindowSuffix(runs(row)) === family)
    const newest = inFamily
      .map((row) => generation(runs(row))?.version ?? '0.0.0')
      .sort(compareAppVersions)
      .at(-1)
    if (ambiguous || (newest ? compareAppVersions(own.version, newest) <= 0 : section !== 'main')) {
      continue
    }
    const follows = rows.findIndex((row) => {
      const listedAs = generation(runs(row))
      return listedAs?.family === family && listedAs.version === newest
    })
    noteAddedModel(model.id, true)
    rows.splice(follows === -1 ? rows.length : follows, 0, optionFor(model))
  }
  return rows
}

/** An answer with the published models its own listing's login can run; other answers pass through. */
export function withPublishedModels<
  T extends Exclude<AgentSessionModelCatalogResult, { origin: 'unknown' }>
>(result: T, listed: AgentModelCatalogEntry | null): T {
  const login = listed?.unavailable ? undefined : listed?.discovered?.personalLogin
  return login
    ? {
        ...result,
        models: withPublishedClaudeModels(result.models, login, knownModelRequirements()),
        ...(login.ownProgram ? { versionFloorsHold: true as const } : {})
      }
    : result
}

const baseId = (id: string) => withoutWindowSuffix(id).replace(/-\d{8}$/, '')
