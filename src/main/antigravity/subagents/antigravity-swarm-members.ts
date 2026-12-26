// Read and classify Swarm worker state from Antigravity's local members.json snapshot.

import { readFile, stat } from 'node:fs/promises'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { NativeChatSubagentState } from '../../../shared/native-chat/native-chat-types'
import {
  classifyReadAgainstCache,
  isStatCleanUnchanged,
  type CachedFileStat
} from '../transcripts/antigravity-racy-stat'
import { isFileMissing } from '../../../shared/errors/errno-code'

const MAX_MEMBERS_BYTES = 256 * 1024

const rawMemberSchema = lazyZodSchema(() =>
  z.looseObject({
    conversation_id: z.string().optional(),
    role: z.string().optional(),
    desired_state: z.string().optional(),
    phase: z.string().optional(),
    wake_mode: z.string().optional(),
    killed: z.boolean().optional(),
    model: z.string().optional(),
    applied_model: z.string().optional(),
    desired_model: z.string().optional()
  })
)

const membersFileSchema = lazyZodSchema(() =>
  z.looseObject({
    members: z.record(z.string(), rawMemberSchema).optional()
  })
)

export type SwarmMemberSnapshot = {
  id: string
  label: string
  state: NativeChatSubagentState
}

export type SwarmMembersReadResult =
  | { kind: 'missing' | 'invalid' | 'error' }
  | { kind: 'unchanged'; stat?: CachedFileStat }
  | {
      kind: 'snapshot'
      stat: CachedFileStat
      members: SwarmMemberSnapshot[]
    }

export async function readSwarmMembersFile(
  membersPath: string,
  prevStat: CachedFileStat,
  forceRead = false
): Promise<SwarmMembersReadResult> {
  const statStartedAt = Date.now()
  let st
  try {
    st = await stat(membersPath)
  } catch (error) {
    return { kind: isFileMissing(error) ? 'missing' : 'error' }
  }
  if (!st.isFile()) {
    return { kind: 'missing' }
  }
  if (!forceRead && isStatCleanUnchanged(st, prevStat)) {
    return { kind: 'unchanged' }
  }
  if (st.size > MAX_MEMBERS_BYTES) {
    return { kind: 'invalid' }
  }
  let text: string
  try {
    text = await readFile(membersPath, 'utf8')
  } catch {
    return { kind: 'error' }
  }
  const cacheCheck = classifyReadAgainstCache(
    st,
    forceRead ? undefined : prevStat,
    text,
    statStartedAt
  )
  if (cacheCheck.kind === 'unchanged') {
    return cacheCheck
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { kind: 'invalid' }
  }
  const parsed = membersFileSchema.safeParse(raw)
  if (!parsed.success || !parsed.data.members) {
    return { kind: 'invalid' }
  }
  const members: SwarmMemberSnapshot[] = []
  for (const [name, member] of Object.entries(parsed.data.members)) {
    if (member.role === 'coordinator' || name === 'coordinator') {
      continue
    }
    const id = member.conversation_id?.trim()
    if (!id) {
      continue
    }
    const phase = (member.phase ?? '').toUpperCase()
    const desired = (member.desired_state ?? '').toUpperCase()
    const wakeMode = (member.wake_mode ?? '').toLowerCase()
    const state: NativeChatSubagentState =
      member.killed === true ||
      phase === 'KILLED' ||
      desired === 'KILLED' ||
      phase === 'STOPPED' ||
      desired === 'STOPPED'
        ? 'stopped'
        : wakeMode === 'mentions' ||
            wakeMode === 'anything' ||
            wakeMode === 'all' ||
            wakeMode === 'any'
          ? 'idle'
          : 'working'
    const model = member.applied_model || member.model || member.desired_model
    members.push({ id, label: model ? `${name} (${model})` : name, state })
  }
  return { kind: 'snapshot', stat: cacheCheck.stat, members }
}
