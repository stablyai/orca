import { ipcRenderer } from 'electron'
import type {
  QuiboRevealedSecret,
  QuiboSecretAddress
} from '../../shared/quibo/organisation-secrets'

export type QuiboSecretsApi = {
  reveal: (address: QuiboSecretAddress) => Promise<QuiboRevealedSecret>
}

export const quiboSecretsApi: QuiboSecretsApi = {
  reveal: (address) => ipcRenderer.invoke('quiboSecrets:reveal', address)
}
