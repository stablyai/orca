import type { NetworkProxySettings } from '../../shared/network/network-proxy'
import type {
  ClaudeAccountSettings,
  ClaudeAccountStore
} from './selection/claude-account-selection'

// Sign-in only reads the proxy, so selection and registration never see network fields.
export type ClaudeAccountServiceStore = Omit<ClaudeAccountStore, 'getSettings'> & {
  getSettings: () => ClaudeAccountSettings & NetworkProxySettings
}
