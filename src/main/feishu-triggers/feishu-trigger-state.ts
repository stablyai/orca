import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { getDataFile } from '../persistence/loading-store/user-data-path'
import { writePluginFileAtomically } from '../plugins/installation/plugin-atomic-file-write'

const FeedState = z.object({
  cursor: z.number(),
  readAt: z.number(),
  pending: z.object({ from: z.number(), until: z.number(), pageToken: z.string() }).optional()
})
const ProfileState = z.object({
  identity: z.string().optional(),
  listeners: z.record(z.string(), z.number()),
  feeds: z.record(z.string(), FeedState)
})
const State = z.object({ profiles: z.record(z.string(), ProfileState) })

export type FeishuFeedState = z.infer<typeof FeedState>
export type FeishuProfileState = z.infer<typeof ProfileState>
export type FeishuTriggerState = z.infer<typeof State>

const statePath = () => join(dirname(getDataFile()), 'orca-feishu-triggers.json')

export async function readFeishuTriggerState(path = statePath()): Promise<FeishuTriggerState> {
  try {
    const state = State.safeParse(JSON.parse(await readFile(path, 'utf-8')))
    if (state.success) {
      return state.data
    }
  } catch {
    // An unreadable checkpoint starts from now.
  }
  return { profiles: {} }
}

export async function writeFeishuTriggerState(
  state: FeishuTriggerState,
  path = statePath()
): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writePluginFileAtomically(path, `${JSON.stringify(state)}\n`)
}
