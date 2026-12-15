// Async brain-directory resolution for session & terminal targets and Swarm directory locator.

import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  agentSessionAccountHomePath,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  parseSwarmMembers,
  SWARM_MEMBERS_MAX_BYTES
} from '../../shared/antigravity-swarm/antigravity-swarm-view-sanitize'
import { isAntigravityHostAccountHome } from './antigravity-host-acp'
import {
  antigravityCanonicalAppDataDir,
  antigravitySessionSlotDir,
  resolveAntigravitySessionSlot
} from './antigravity-session-store'
import { readContainedBoundedFile } from './antigravity-swarm-contained-io'
import {
  FLAT_CONVERSATION_ID_RE,
  isPathWithinRealBrain,
  isValidSwarmConversationId,
  resolveBrainSubpath,
  V1_ACTOR_RE,
  V1_LEAF_RE,
  V1_REALM_RE
} from './antigravity-swarm-paths'

export type LocatedSwarm = {
  brainDir: string
  swarmRootConvId: string
  swarmDir: string
  hasMembers: boolean
  hasAnchor: boolean
}

/** Candidate `brain/` dirs for a structured session (slot first, then canonical, then ~/.gemini/antigravity-cli). */
export function resolveSessionSwarmBrainDirs(input: {
  sessionId: string
  accountHome?: AgentSessionAccountHome
  dataDirectory: string
  userHome?: string
}): string[] {
  const userHome = input.userHome ?? homedir()
  const geminiDir = input.accountHome ? agentSessionAccountHomePath(input.accountHome) : null
  const isHostAgyHome =
    input.accountHome !== undefined && isAntigravityHostAccountHome(input.accountHome)

  const appDataCandidates: string[] = [
    antigravitySessionSlotDir(input.dataDirectory, input.sessionId)
  ]
  if (geminiDir) {
    appDataCandidates.push(
      resolveAntigravitySessionSlot(input.dataDirectory, input.sessionId, geminiDir).slotDir
    )
    appDataCandidates.push(antigravityCanonicalAppDataDir(geminiDir, !isHostAgyHome))
    if (isHostAgyHome) {
      appDataCandidates.push(join(geminiDir, 'antigravity-cli'))
    }
  }
  appDataCandidates.push(join(userHome, '.gemini', 'antigravity-cli'))

  return [...new Set(appDataCandidates.map((dir) => resolve(dir, 'brain')))]
}

/** Candidate `brain/` dirs for a terminal (`agy` TUI) session. */
export function resolveTerminalSwarmBrainDirs(input?: {
  userHome?: string
  extraAppDataDirs?: readonly string[]
}): string[] {
  const userHome = input?.userHome ?? homedir()
  const appDataCandidates = [
    ...(input?.extraAppDataDirs ?? []),
    join(userHome, '.gemini', 'antigravity-cli')
  ]
  return [...new Set(appDataCandidates.map((dir) => resolve(dir, 'brain')))]
}

async function safeReaddir(dirPath: string): Promise<string[]> {
  try {
    return await readdir(dirPath)
  } catch {
    return []
  }
}

async function listQualifiedIdsInBrain(brainDir: string, matchLeaf?: string): Promise<string[]> {
  const v1Dir = join(brainDir, 'v1')
  if (!(await isPathWithinRealBrain(brainDir, v1Dir))) {
    return []
  }
  const out: string[] = []
  for (const realm of await safeReaddir(v1Dir)) {
    const realmDir = join(v1Dir, realm)
    if (!V1_REALM_RE.test(realm) || !(await isPathWithinRealBrain(brainDir, realmDir))) {
      continue
    }
    for (const actor of await safeReaddir(realmDir)) {
      const actorDir = join(realmDir, actor)
      if (
        actor.includes('..') ||
        !V1_ACTOR_RE.test(actor) ||
        !(await isPathWithinRealBrain(brainDir, actorDir))
      ) {
        continue
      }
      const leaves = matchLeaf ? [matchLeaf] : await safeReaddir(actorDir)
      for (const leaf of leaves) {
        if (V1_LEAF_RE.test(leaf)) {
          out.push(`v1/${realm}/${actor}/${leaf}`)
        }
      }
    }
  }
  return out
}

async function probeSwarmRoot(brainDir: string, convId: string): Promise<LocatedSwarm | null> {
  const swarmDir = resolveBrainSubpath(brainDir, convId, '.system_generated', 'swarm')
  if (!swarmDir) {
    return null
  }
  const [hasMembers, hasAnchor] = await Promise.all([
    isPathWithinRealBrain(brainDir, join(swarmDir, 'members.json'), true),
    isPathWithinRealBrain(brainDir, join(swarmDir, 'swarm.json'), true)
  ])
  if (!hasMembers && !hasAnchor) {
    return null
  }
  return { brainDir, swarmRootConvId: convId, swarmDir, hasMembers, hasAnchor }
}

async function membersFileHasConv(
  brainDir: string,
  membersPath: string,
  convId: string
): Promise<boolean> {
  const read = await readContainedBoundedFile(brainDir, membersPath, SWARM_MEMBERS_MAX_BYTES)
  if (read.kind !== 'ok') {
    return false
  }
  const roster = parseSwarmMembers(read.buffer.toString('utf8'))
  if (!roster) {
    return false
  }
  return Object.values(roster.members).some((member) => member.conversationId === convId)
}

/**
 * Locates the swarm directory for a conversation ID across ordered `brain/` candidates.
 * Checks direct coordinator dir, nested `v1/` leaf match, and (as fallback) worker membership.
 */
export async function locateSwarmInBrainDirs(
  brainDirs: readonly string[],
  convId: string
): Promise<LocatedSwarm | null> {
  if (!isValidSwarmConversationId(convId)) {
    return null
  }

  for (const brainDir of brainDirs) {
    const direct = await probeSwarmRoot(brainDir, convId)
    if (direct) {
      return direct
    }
  }

  if (FLAT_CONVERSATION_ID_RE.test(convId)) {
    let found: LocatedSwarm | null = null
    for (const brainDir of brainDirs) {
      for (const qid of await listQualifiedIdsInBrain(brainDir, convId)) {
        const hit = await probeSwarmRoot(brainDir, qid)
        if (!hit) {
          continue
        }
        if (found) {
          return null
        }
        found = hit
      }
    }
    if (found) {
      return found
    }
  }

  for (const brainDir of brainDirs) {
    const flatCandidates = (await safeReaddir(brainDir)).filter((id) =>
      FLAT_CONVERSATION_ID_RE.test(id)
    )
    const allIds = [...flatCandidates, ...(await listQualifiedIdsInBrain(brainDir))]
    for (const rootId of allIds) {
      const hit = await probeSwarmRoot(brainDir, rootId)
      if (
        hit?.hasMembers &&
        (await membersFileHasConv(brainDir, join(hit.swarmDir, 'members.json'), convId))
      ) {
        return hit
      }
    }
  }

  return null
}
