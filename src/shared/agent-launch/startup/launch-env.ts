type LaunchEnv = Readonly<Record<string, string>>

/** Updater overrides belong to this launch, not the saved session's environment. */
export function resolveLaunchEnvs<T>(
  agentEnv: T,
  command: { sessionOptionEnv?: LaunchEnv; startupEnv?: LaunchEnv }
) {
  const savedEnv = command.sessionOptionEnv
    ? { ...agentEnv, ...command.sessionOptionEnv }
    : agentEnv
  return {
    savedEnv,
    agentEnv: command.startupEnv ? { ...savedEnv, ...command.startupEnv } : savedEnv
  }
}
