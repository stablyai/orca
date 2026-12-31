import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

export type SkillIpcSender = IpcMainInvokeEvent['sender']

type SkillIpcRegistration = {
  ipc: IpcHandleRegistrar
  isTrustedSender: (sender: SkillIpcSender) => boolean
}

let active: SkillIpcRegistration | null = null

export function withSkillIpcRegistrar(
  ipc: IpcHandleRegistrar,
  isTrustedSender: SkillIpcRegistration['isTrustedSender'],
  register: () => void
): void {
  const previous = active
  active = { ipc, isTrustedSender }
  try {
    register()
  } finally {
    active = previous
  }
}

export function handleMainWindowSkillIpc<Args extends unknown[], Result>(
  channel: string,
  listener: (event: IpcMainInvokeEvent, ...args: Args) => Result
): void {
  if (!active) {
    throw new Error(`Skill IPC registered outside withSkillIpcRegistrar: ${channel}`)
  }
  const { ipc, isTrustedSender } = active
  ipc.handle(channel, (event, ...args) => {
    if (!isTrustedSender(event.sender)) {
      throw new Error('Unauthorized skill IPC sender')
    }
    return listener(event, ...(args as Args))
  })
}
