// A server's main running the real layout commands. It publishes the frame before it answers.

import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { applyLayoutCommand } from '../../../../../../shared/workspace-layout/workspace-layout-commands'
import type {
  LayoutApplyReply,
  LayoutCommand
} from '../../../../../../shared/workspace-layout/workspace-layout-command-types'
import { workspaceLayoutModelFromPublished } from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-from-published'
import {
  publishWorkspaceLayout,
  type PublishedWorkspaceLayout
} from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { mainLayoutFrameSender } from '../../testing/main-loaded-layout-frames.test-fixture'
import type { FakeLayoutStream, createFakeLayoutStreams } from './server-layout-frames.test-fixture'
import { senderSnapshot } from './server-layout-frames.test-fixture'

export function createFakeServerMain(
  streams: ReturnType<typeof createFakeLayoutStreams>,
  layouts: Record<string, PublishedWorkspaceLayout>
) {
  let model = workspaceLayoutModelFromPublished('local', layouts)
  let seq = 1
  let stream: FakeLayoutStream | null = null
  const frames = mainLayoutFrameSender()
  const published = (): Record<string, PublishedWorkspaceLayout> =>
    Object.fromEntries(
      Object.entries(model.workspaces).map(([key, workspace]) => [
        key,
        publishWorkspaceLayout(workspace, 'local')
      ])
    )
  const publish = (key: string, layout: PublishedWorkspaceLayout): void => {
    seq += 1
    if (stream && !stream.closed) {
      streams.send(stream, frames.records(key, layout, seq))
    }
  }
  const sent: LayoutCommand[] = []
  return {
    /** Every command the desktop sent this server, as sent. */
    sent,
    /** Opens the desktop's stream to this server with its snapshot. */
    connect: (to: FakeLayoutStream): void => {
      stream = to
      streams.send(to, senderSnapshot(frames, published(), seq))
    },
    /** Publishes a change made on the server itself. */
    change: (key: string, layout: PublishedWorkspaceLayout): void => {
      model = workspaceLayoutModelFromPublished('local', { ...published(), [key]: layout })
      publish(key, layout)
    },
    /** This computer's main gives the workspace to another window, or back to this one. */
    share: (key: string, here: boolean): void => {
      if (stream && !stream.closed) {
        seq += 1
        const layout = published()[key]!
        streams.send(stream, {
          type: 'records',
          epoch: 'main-epoch',
          seq,
          workspaces: [here ? { key, change: 'layout', layout } : { key, change: 'removed' }]
        })
      }
    },
    reply: async (command: LayoutCommand): Promise<LayoutApplyReply> => {
      sent.push(command)
      // Never inside the send: the window is mid-frame when it hands tabs over.
      await Promise.resolve()
      const applied = applyLayoutCommand(model, command, {
        mintId: createBrowserUuid,
        mintLeafId: createBrowserUuid,
        now: () => 5
      })
      if (!applied.ok) {
        return applied
      }
      model = applied.model
      publish(command.workspace, published()[command.workspace]!)
      return { ok: true, result: applied.result, frameSeq: seq }
    }
  }
}
