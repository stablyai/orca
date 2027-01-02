import { useEffect, useRef } from 'react'
import type { AgentCatalogRowProps } from './AgentCatalogRow'
import { agentPermissionEnv } from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import { resolveTuiAgentPermissionMode } from '#shared/agent-launch/permissions/tui-agent-permissions'
import { scheduleSettingsListReveal } from '../../section-layout/settings-list-scroll'

export function agentCatalogRowInitiallyExpanded(row: AgentCatalogRowProps): boolean {
  const permissionEnv = agentPermissionEnv(
    row.agentId,
    row.permissionChoice?.choice ?? 'full-access'
  )
  // Remote hosts report only names. The permission's own variable is not a customization.
  const hasCustomEnv =
    row.environmentNames?.some((name) => !Object.hasOwn(permissionEnv, name)) ??
    Object.entries(row.envOverride).some(([name, value]) => permissionEnv[name] !== value)
  return (
    Boolean(row.cmdOverride) ||
    (row.argsOverride !== row.defaultArgs &&
      resolveTuiAgentPermissionMode({
        agent: row.agentId,
        agentArgs: row.argsOverride,
        agentEnv: row.envOverride
      }) === 'mixed') ||
    hasCustomEnv
  )
}

export function useAgentCatalogRowExpansion(cmdOpen: boolean, setCmdOpen: (open: boolean) => void) {
  const rowRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const permissionRef = useRef<HTMLDivElement>(null)
  const revealFrame = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (revealFrame.current !== null) {
        cancelAnimationFrame(revealFrame.current)
      }
    },
    []
  )
  const reveal = (focusPermission = false): void => {
    if (revealFrame.current !== null) {
      cancelAnimationFrame(revealFrame.current)
    }
    revealFrame.current = scheduleSettingsListReveal(() => {
      const panel = panelRef.current
      if (!panel) {
        return null
      }
      if (focusPermission) {
        const control = permissionRef.current
        const button =
          control?.querySelector<HTMLElement>('[aria-checked="true"]') ??
          control?.querySelector<HTMLElement>('button')
        button?.focus({ preventScroll: true })
        return button ?? panel
      }
      // The whole row, so a tall panel scrolls its header to the top instead of past it.
      return rowRef.current ?? panel
    })
  }
  const openPermission = (): void => {
    setCmdOpen(true)
    reveal(true)
  }
  const toggleOpen = (): void => {
    setCmdOpen(!cmdOpen)
    if (!cmdOpen) {
      reveal()
    } else if (revealFrame.current !== null) {
      cancelAnimationFrame(revealFrame.current)
    }
  }
  return { rowRef, panelRef, permissionRef, openPermission, toggleOpen }
}
