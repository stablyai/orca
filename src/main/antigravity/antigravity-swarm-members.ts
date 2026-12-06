// Read and classify Swarm worker state from Antigravity's local members.json snapshot.

import { readFile, stat } from 'node:fs/promises'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { NativeChatSubagentState } from '../../shared/native-chat/native-chat-types'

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

export async function readSwarmMembersFile(
  membersPath: string,
  prevStat: { mtimeMs: number; size: number },
  forceRead = false
): Promise<{ stat: { mtimeMs: number; size: number }; members: SwarmMemberSnapshot[] } | null> {
  let st
  try {
    st = await stat(membersPath)
  } catch {
    return null
  }
  if (
    !st.isFile() ||
    st.size > MAX_MEMBERS_BYTES ||
    (!forceRead && st.mtimeMs === prevStat.mtimeMs && st.size === prevStat.size)
  ) {
    return null
  }
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(membersPath, 'utf8'))
  } catch {
    return null
  }
  const parsed = membersFileSchema.safeParse(raw)
  if (!parsed.success || !parsed.data.members) {
    return null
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
  return { stat: { mtimeMs: st.mtimeMs, size: st.size }, members }
}
