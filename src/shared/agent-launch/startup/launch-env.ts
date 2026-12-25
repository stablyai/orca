export function withLaunchEnv<T>(agentEnv: T, launchEnv?: Readonly<Record<string, string>>) {
  return launchEnv ? { ...agentEnv, ...launchEnv } : agentEnv
}
