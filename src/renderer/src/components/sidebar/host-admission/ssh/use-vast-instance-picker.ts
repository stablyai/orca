import { useRef, useState } from 'react'
import {
  VAST_SSH_USERNAME,
  type VastInstanceListFailure,
  type VastInstanceSummary
} from '../../../../../../shared/vast/vast-instance-types'
import type { SshTarget } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import { EMPTY_FORM, type EditingTarget } from '../../../ssh-host-form/ssh-target-draft'

export type VastPickerRow = VastInstanceSummary & { alreadyInOrca: boolean }

export type VastPickerKeyError = 'key-rejected' | 'no-secure-storage'

export type VastPickerState =
  | { view: 'loading' }
  | { view: 'key'; error: VastPickerKeyError | null; saving: boolean }
  | { view: 'instances'; rows: VastPickerRow[]; truncated: boolean }
  | { view: 'failed'; reason: Exclude<VastInstanceListFailure, 'no-key' | 'key-rejected'> }

type SavedSshRoute = Pick<SshTarget, 'host' | 'port' | 'username'>

function isSavedRoute(instance: VastInstanceSummary, targets: readonly SavedSshRoute[]): boolean {
  const ssh = instance.ssh
  return (
    ssh !== null &&
    targets.some(
      (target) =>
        target.host.toLowerCase() === ssh.host.toLowerCase() &&
        target.port === ssh.port &&
        target.username === VAST_SSH_USERNAME
    )
  )
}

export function vastInstanceName(instance: Pick<VastInstanceSummary, 'id' | 'label'>): string {
  return instance.label ?? `vast-${instance.id}`
}

/** The add-host form for an instance; null while it has no SSH address to dial. */
export function sshFormForVastInstance(instance: VastInstanceSummary): EditingTarget | null {
  if (!instance.ssh) {
    return null
  }
  return {
    ...EMPTY_FORM,
    label: vastInstanceName(instance),
    host: instance.ssh.host,
    port: String(instance.ssh.port),
    username: VAST_SSH_USERNAME
  }
}

export type VastInstancePicker = {
  state: VastPickerState
  load: () => Promise<void>
  saveKey: (key: string) => Promise<void>
  forgetKey: () => Promise<void>
}

export function useVastInstancePicker(): VastInstancePicker {
  const [state, setState] = useState<VastPickerState>({ view: 'loading' })
  // A slow answer must not replace what a later action already showed.
  const generation = useRef(0)

  const load = async (): Promise<void> => {
    const current = generation.current + 1
    generation.current = current
    setState({ view: 'loading' })
    let next: VastPickerState
    try {
      const [listed, targets] = await Promise.all([
        window.api.vast.listInstances(),
        window.api.ssh.listTargets()
      ])
      if (listed.ok) {
        next = {
          view: 'instances',
          rows: listed.instances.map((instance) => ({
            ...instance,
            alreadyInOrca: isSavedRoute(instance, targets)
          })),
          truncated: listed.truncated
        }
      } else if (listed.reason === 'no-key') {
        next = { view: 'key', error: null, saving: false }
      } else if (listed.reason === 'key-rejected') {
        next = { view: 'key', error: 'key-rejected', saving: false }
      } else {
        next = { view: 'failed', reason: listed.reason }
      }
    } catch {
      next = { view: 'failed', reason: 'unexpected-answer' }
    }
    if (current === generation.current) {
      setState(next)
    }
  }

  const saveKey = async (key: string): Promise<void> => {
    setState({ view: 'key', error: null, saving: true })
    try {
      const saved = await window.api.vast.saveKey({ key })
      if (!saved.ok) {
        setState({ view: 'key', error: saved.reason, saving: false })
        return
      }
    } catch {
      setState({ view: 'failed', reason: 'unexpected-answer' })
      return
    }
    await load()
  }

  const forgetKey = async (): Promise<void> => {
    generation.current += 1
    try {
      await window.api.vast.clearKey()
      setState({ view: 'key', error: null, saving: false })
    } catch {
      setState({ view: 'failed', reason: 'unexpected-answer' })
    }
  }

  return { state, load, saveKey, forgetKey }
}
