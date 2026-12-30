import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { toSafeDisplayLine } from '#shared/text/display-text-safety'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import type { PluginHostMethodContext } from './plugin-host-method-bind'
import { pluginHostRpc as rpc } from './plugin-host-runtime-call'
import {
  automationAnswer,
  pluginOwnsAutomation,
  type PluginAutomationRecord
} from './plugin-automation-projection'
import type {
  PluginConfirmationAutomation,
  PluginConfirmationSubject
} from '../../consent/plugin-confirmation-subject'

const automationShowAnswer = lazyZodSchema(() => z.object({ automation: automationAnswer }))
const repoListAnswer = lazyZodSchema(() =>
  z.object({
    repos: z.array(z.object({ id: z.string(), displayName: z.string().optional() }))
  })
)
const folderShowAnswer = lazyZodSchema(() =>
  z.object({ folderWorkspace: z.object({ name: z.string() }).nullable() })
)

export type PluginAutomationRefusal = { reason: 'cancelled' | 'consent-unavailable' | 'changed' }

/** What a question asks; Orca adds which automation it is about. */
export type PluginAutomationQuestion = DistributiveOmit<PluginConfirmationSubject, 'automation'>
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

async function showAutomation(
  ctx: PluginHostMethodContext,
  automationId: string
): Promise<PluginAutomationRecord> {
  return automationShowAnswer.parse(
    await rpc(ctx.services)('automation.show', { id: automationId })
  ).automation
}

/** A folder workspace's name, else the worktree's folder name. */
async function confirmationWorkspace(
  ctx: PluginHostMethodContext,
  workspaceId: string
): Promise<string> {
  const folderWorkspaceId = folderIdOfSelector(workspaceId)
  if (folderWorkspaceId !== undefined) {
    const { folderWorkspace } = folderShowAnswer.parse(
      await rpc(ctx.services)('folderWorkspace.show', { folderWorkspaceId })
    )
    // A saved name may hold bidi controls that would reorder the consent text.
    return toSafeDisplayLine(folderWorkspace?.name ?? '') || workspaceId
  }
  const { suggestionPathBasename } =
    await import('#shared/worktree/naming/worktree-name-suggestion')
  return suggestionPathBasename(
    splitWorktreeIdForFilesystem(workspaceId)?.worktreePath ?? workspaceId
  )
}

/** Which automation this is, as the person can tell it apart from one with the same name. */
async function confirmationIdentity(
  ctx: PluginHostMethodContext,
  automation: PluginAutomationRecord
): Promise<PluginConfirmationAutomation> {
  const projectId = automation.runContext?.repoId ?? automation.projectId
  const { repos } = repoListAnswer.parse(await rpc(ctx.services)('repo.list', {}))
  const workspace =
    automation.workspaceMode === 'existing' && automation.workspaceId
      ? await confirmationWorkspace(ctx, automation.workspaceId)
      : null
  return {
    id: automation.id,
    name: automation.name,
    project: repos.find((repo) => repo.id === projectId)?.displayName || null,
    workspace,
    schedule: automation.rrule
  }
}

/**
 * Null when the plugin may go ahead: `question` asks nothing, or the person allowed it and the
 * automation is still what they were shown. Headless serve cannot ask.
 */
export async function pluginAutomationRefusal(
  ctx: PluginHostMethodContext,
  automationId: string,
  question: (current: PluginAutomationRecord, own: boolean) => PluginAutomationQuestion | null
): Promise<PluginAutomationRefusal | null> {
  const shown = await showAutomation(ctx, automationId)
  const asked = question(shown, pluginOwnsAutomation(shown, ctx.pluginId))
  if (!asked) {
    return null
  }
  if (!ctx.services.confirm) {
    return { reason: 'consent-unavailable' }
  }
  const automation = await confirmationIdentity(ctx, shown)
  // SAFETY: asked is already an automation subject and only gains its shown identity.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: asked is already an automation subject.
  const subject = { ...asked, automation } as PluginConfirmationSubject
  const answer = await ctx.services.confirm(ctx.pluginId, subject, ctx.scope)
  if (answer !== 'allowed') {
    return { reason: answer === 'cancelled' ? 'cancelled' : 'consent-unavailable' }
  }
  // The person answered about the record they saw; one edited meanwhile is another question.
  const now = await showAutomation(ctx, automationId).catch(() => null)
  return now?.updatedAt === shown.updatedAt ? null : { reason: 'changed' }
}
