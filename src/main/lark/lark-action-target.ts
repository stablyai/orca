// Turns an `orca lark` ref or name into one Feishu / Lark destination, or says why it can't.
import { botLarkApps, type Bot } from '#shared/bot-types'
import type { ConnectorActionResponse } from '#shared/connector-action-contract'
import type { LarkActionHost } from './lark-action-context'
import {
  formatLarkChatRef,
  formatLarkUserRef,
  parseLarkRef,
  type ParsedLarkRef
} from './lark-action-refs'
import { listLarkDirectory } from './lark-people-directory'

type MatchCandidate = {
  ref: string
  label: string
  exact: boolean
  personName?: string
  /** A failed group listing may have hidden another destination with this name. */
  nameUnsure?: true
}

export function appDisplayName(app: {
  tenantName?: string
  botName?: string
  appId: string
}): string {
  return app.tenantName || app.botName || app.appId
}

export async function findLarkCandidates(
  host: LarkActionHost,
  bot: Bot,
  rawQuery: string,
  workspaceRef?: string
): Promise<
  { matches: MatchCandidate[]; incomplete: boolean; mayMissGroups: boolean } | { error: string }
> {
  const apps = botLarkApps(bot)
  if (apps.length === 0) {
    return { error: 'This bot has no Feishu / Lark app connected.' }
  }
  let targetApps = apps
  if (workspaceRef) {
    const parsedWs = parseLarkRef(workspaceRef)
    if (!parsedWs || parsedWs.kind !== 'workspace') {
      return {
        error: 'Pass a Feishu / Lark workspace ref from `orca bot connectors` to --workspace.'
      }
    }
    targetApps = apps.filter((app) => app.appId === parsedWs.appId)
    if (targetApps.length === 0) {
      return { error: "That Feishu / Lark workspace isn't connected to this bot." }
    }
  }
  const trimmed = rawQuery.trim()
  const personOnly = trimmed.startsWith('@')
  const groupOnly = trimmed.startsWith('#')
  const query = trimmed.replace(/^[@#]/, '').trim()
  const needle = query.toLowerCase()
  // A group's own name may start with "#".
  const typed = trimmed.toLowerCase()
  const multi = apps.length > 1
  const matches: MatchCandidate[] = []
  const groupNameMatches: MatchCandidate[] = []
  let groupsCutShort = false
  let incomplete = false
  let mayMissGroups = false
  for (const app of targetApps) {
    const suffix = multi ? ` (${appDisplayName(app)})` : ''
    const dir = await listLarkDirectory(host, app.appId, apps, query)
    if (!dir.complete) {
      incomplete = true
    }
    if (!personOnly) {
      mayMissGroups ||= !dir.groupsComplete
      groupsCutShort ||= dir.groupsCutShort
      for (const group of dir.groups ?? []) {
        const byId = group.chatId.toLowerCase() === needle
        const name = group.name.toLowerCase()
        const candidate: MatchCandidate = {
          ref: formatLarkChatRef(app.appId, group.chatId),
          label: `${group.name} (Feishu group${suffix ? ` · ${appDisplayName(app)}` : ''})`,
          exact: byId || name === needle || name === typed
        }
        matches.push(candidate)
        if (candidate.exact && !byId) {
          groupNameMatches.push(candidate)
        }
      }
    }
    if (groupOnly) {
      continue
    }
    const seenByName = new Set(
      host.stateStore
        .listSeenPeople(app.appId)
        .filter((seen) => seen.name.toLowerCase() === needle)
        .map((seen) => seen.openId)
    )
    for (const person of dir.people) {
      if (person.app) {
        // Lark lets no bot DM another, so it is only ever tagged.
        matches.push({
          ref: formatLarkUserRef(app.appId, person.openId),
          label: `${person.name}${suffix} · another app's bot; tag it with <@${person.openId}>`,
          exact: false
        })
        continue
      }
      const byId = person.openId.toLowerCase() === needle
      matches.push({
        ref: formatLarkUserRef(app.appId, person.openId),
        label: `${person.name}${suffix} · post to it to DM them`,
        exact: byId || person.name.toLowerCase() === needle,
        ...(byId ? {} : { personName: person.name }),
        ...(!byId && dir.groupsCutShort && !seenByName.has(person.openId)
          ? { nameUnsure: true as const }
          : {})
      })
    }
  }
  if (groupsCutShort) {
    for (const match of groupNameMatches) {
      match.nameUnsure = true
    }
  }
  matches.sort((a, b) => Number(b.exact) - Number(a.exact))
  return { matches, incomplete, mayMissGroups }
}

export async function resolveLarkTarget(
  host: LarkActionHost,
  bot: Bot,
  rawRef: string | undefined,
  options: { workspaceRef?: string; forTrigger?: boolean } = {}
): Promise<
  | { dest: ParsedLarkRef; label: string }
  // sameName: another place has, or may have, exactly that name.
  | { refusal: Extract<ConnectorActionResponse, { ok: false }>; sameName?: true }
> {
  const nothingSent = options.forTrigger ? '' : ' Nothing sent.'
  if (!rawRef?.trim()) {
    return {
      refusal: {
        ok: false,
        refusal: 'invalid_args',
        message: `Pass a Feishu / Lark ref or name from \`orca lark find\`.${nothingSent}`
      }
    }
  }
  const parsed = parseLarkRef(rawRef)
  if (parsed) {
    return { dest: parsed, label: rawRef.trim() }
  }
  const found = await findLarkCandidates(host, bot, rawRef, options.workspaceRef)
  if ('error' in found) {
    return {
      refusal: { ok: false, refusal: 'not_connected', message: `${found.error}${nothingSent}` }
    }
  }
  const exact = found.matches.filter((m) => m.exact)
  if (exact.length === 1) {
    const dest = parseLarkRef(exact[0]!.ref)
    const { personName, nameUnsure } = exact[0]!
    if (dest && nameUnsure) {
      const kind = personName ? 'person' : 'group'
      const namesakes = personName && found.mayMissGroups ? 'person or group' : kind
      return {
        sameName: true,
        refusal: {
          ok: false,
          refusal: 'ambiguous',
          message: `Orca couldn't list all of this bot's Feishu / Lark groups, so another ${namesakes} may also be named "${rawRef.trim().replace(/^[@#]/, '')}".${nothingSent} Try again, or pass the ${kind}'s ref:\n  ${exact[0]!.ref}  ${exact[0]!.label}`
        }
      }
    }
    // An unlisted group may own this name; an app that isn't connected is refused by the verb instead.
    if (dest && personName && found.mayMissGroups && host.getRestClient(dest.appId)) {
      return {
        sameName: true,
        refusal: {
          ok: false,
          refusal: 'ambiguous',
          message: `"${rawRef.trim()}" is a person, but Orca couldn't list all of this bot's Feishu / Lark groups, so a group may have that name too.${nothingSent} For the person, pass "@${personName}" or their ref; for a group, pass its ref:\n  ${exact[0]!.ref}  ${exact[0]!.label}`
        }
      }
    }
    if (dest) {
      return { dest, label: exact[0]!.label }
    }
  }
  if (found.matches.length === 0) {
    return {
      refusal: {
        ok: false,
        refusal: 'not_found',
        message: `Nothing in Feishu / Lark matches "${rawRef.trim()}".${nothingSent} Run \`orca lark find <name>\` to list groups and known people.`
      }
    }
  }
  const choices = found.matches
    .slice(0, 8)
    .map((m) => `  ${m.ref}  ${m.label}`)
    .join('\n')
  const message =
    found.matches.length === 1 && exact.length === 0
      ? `No exact match was found for "${rawRef.trim()}" in Feishu / Lark.${nothingSent} If you meant this destination, pass the ref below.\n${choices}`
      : `"${rawRef.trim()}" matches more than one Feishu / Lark destination.${nothingSent} Choose one ref:\n${choices}`
  return {
    ...(exact.length > 1 ? { sameName: true as const } : {}),
    refusal: {
      ok: false,
      refusal: 'ambiguous',
      message
    }
  }
}
