// Release gate for in-chat agent switching. Off hides every switch surface and the host refuses switches.
const PROVIDER_SWITCH_RELEASED = false

export function isAgentSessionProviderSwitchReleased(): boolean {
  return PROVIDER_SWITCH_RELEASED
}
