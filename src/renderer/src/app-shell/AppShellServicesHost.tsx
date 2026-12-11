import { useAppShellServices } from './use-app-shell-services'

/** Mounts app-lifetime IPC and background shell hooks outside App.js so first paint parses less JS. */
export default function AppShellServicesHost(): null {
  useAppShellServices()
  return null
}
