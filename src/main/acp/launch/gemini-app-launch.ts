import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { directoryAccountBinding } from './acp-account-binding'
import type { AcpLaunchSpec } from './acp-launch-contract'
import type { AcpStructuredLaunch, AcpStructuredLaunchPartDeps } from './acp-launch-invocation'
import { resolveAcpLaunchResume } from '../session/start/acp-session-reopen-failure'
import type { StructuredAgentLaunchPartResolver } from '../../runtime/agent-session/launch/structured-agent-launch-composition'

export const GEMINI_APP_SPEC: AcpLaunchSpec = {
  agent: 'gemini-app',
  command: 'orca-gemini-app',
  ignoreAgentCommandSetting: true,
  args: () => [],
  env: {},
  dialect: { injectedPromptIdentity: true },
  loginCommand: [],
  account: directoryAccountBinding('ORCA_GEMINI_APP_HOME', (home) => home),
  installDirectories: () => [],
  modelDiscovery: { kind: 'unavailable', reason: 'Choose the model in Gemini App.' },
  transcriptImport: null,
  sessionHistory: {
    rowAgents: [],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: () => null
  },
  keepsEverySession: true
}

export function geminiAppCommand(): string {
  if (process.platform !== 'darwin' || process.type !== 'browser') {
    throw new Error('Gemini App needs the local macOS desktop.')
  }
  return join(dirname(process.execPath), GEMINI_APP_SPEC.command)
}

// Only the signed sibling helper. No shell, PATH lookup, CLI account, tools or workspace instructions.
export function geminiAppLaunchPart(
  spec: AcpLaunchSpec,
  deps: AcpStructuredLaunchPartDeps
): StructuredAgentLaunchPartResolver<AcpStructuredLaunch> {
  return async (basis, { sessionId }) => {
    const { record } = basis
    if (
      record.location.executionHostId !== 'local' ||
      record.location.wslDistro !== null ||
      basis.toolFree ||
      basis.readOnly ||
      (basis.permissionMode && basis.permissionMode !== 'ask')
    ) {
      throw new Error('Use a local Gemini App chat with Ask permissions.')
    }
    const command = geminiAppCommand()
    await access(command, constants.X_OK)
    return {
      launch: {
        spec,
        sessionId,
        dataDirectory: deps.dataDirectory,
        command,
        prefixArgs: [],
        args: [join(deps.dataDirectory, 'gemini-app'), sessionId],
        fullAccess: false,
        allowUserOverrides: false,
        // macOS Accessibility (AXIsProcessTrusted) belongs to the main Orca app bundle,
        // not the background Orca Agents daemon, so launch the sibling helper directly.
        appBoundGrants: true,
        accountHome: record.accountHome,
        resume: await resolveAcpLaunchResume({
          agent: spec.agent,
          sessionId,
          dialect: spec.dialect,
          providerHandleChain: record.providerHandleChain,
          savedSession: deps.savedSession
        })
      },
      env: {},
      inheritedEnvToDelete: Object.keys(deps.inheritedEnv ?? process.env).filter(
        (key) => !['HOME', 'USER', 'TMPDIR', 'LANG', 'PATH'].includes(key)
      )
    }
  }
}
