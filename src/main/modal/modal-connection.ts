import {
  MODAL_FAILURE_COPY,
  type ModalConnectResult,
  type ModalConnectionStatus,
  type ModalContainerListResult,
  type ModalToken
} from '#shared/modal/modal-connection'
import { checkModalToken, listModalContainers, type ModalCliDeps } from './modal-cli'
import {
  clearModalToken,
  modalTokenProtection,
  readModalToken,
  saveModalToken
} from './modal-token-store'

/** Saves the token only after Modal accepted it, so a typo never replaces a working one. */
export async function connectModal(
  token: ModalToken,
  deps: ModalCliDeps = {}
): Promise<ModalConnectResult> {
  const check = await checkModalToken(token, deps)
  if (check.ok) {
    await saveModalToken(token)
  }
  return check
}

export async function disconnectModal(): Promise<void> {
  await clearModalToken()
}

export async function getModalConnectionStatus(
  deps: ModalCliDeps = {}
): Promise<ModalConnectionStatus> {
  const token = await readModalToken()
  if (!token) {
    return { connected: false }
  }
  const [credentialProtection, check] = await Promise.all([
    modalTokenProtection(),
    checkModalToken(token, deps)
  ])
  return { connected: true, credentialProtection, check }
}

export async function listConnectedModalContainers(
  options: { environment?: string } = {},
  deps: ModalCliDeps = {}
): Promise<ModalContainerListResult> {
  const token = await readModalToken()
  if (!token) {
    return { ok: false, code: 'notConnected', error: MODAL_FAILURE_COPY.notConnected }
  }
  return listModalContainers(token, options, deps)
}
