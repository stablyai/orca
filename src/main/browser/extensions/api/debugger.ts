import { webContents } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  BrowserExtensionApiError,
  defineBrowserExtensionMethod,
  extensionHasPermission,
  registerBrowserExtensionNamespace,
  type BrowserExtensionCaller
} from '../api-runtime/browser-extension-namespace-registry'
import {
  releaseDebuggerHeldInput,
  runDebuggerCommand
} from '../debugger/browser-extension-debugger-commands'
import {
  isDebuggableUrl,
  screenDebuggerCommand,
  type DebuggerCommandAccess
} from '../debugger/browser-extension-debugger-policy'
import {
  createDebuggerAttachment,
  detachDebuggerAttachment,
  findDebuggerAttachment,
  hasDebuggerAttachment,
  isDebuggerAttachmentLive,
  type DebuggeeName
} from '../debugger/browser-extension-debugger-sessions'
import { browserExtensionHostPatternsInSession } from '../permissions/browser-extension-session-permissions'
import {
  listBrowserExtensionTabs,
  requireCallerTab
} from '../tabs-and-windows/browser-extension-tab-model'

const debuggeeSchema = lazyZodSchema(() =>
  z.object({
    tabId: z.number().int().optional(),
    targetId: z.string().optional(),
    extensionId: z.string().optional(),
    sessionId: z.string().optional()
  })
)

type Debuggee = z.infer<typeof debuggeeSchema>

function describeDebuggee(debuggee: Debuggee): string {
  return debuggee.tabId === undefined
    ? `target with id: ${debuggee.targetId ?? debuggee.extensionId}`
    : `tab with id: ${debuggee.tabId}`
}

/** The page a debuggee names, only if it is a tab in the caller's own session. */
function resolvePage(
  caller: BrowserExtensionCaller,
  debuggee: Debuggee
): { contents: Electron.WebContents; name: DebuggeeName } {
  if (debuggee.tabId !== undefined) {
    const { contents } = requireCallerTab(caller, debuggee.tabId)
    return { contents, name: { tabId: debuggee.tabId } }
  }
  const target = debuggee.targetId ? webContents.fromDevToolsTargetId(debuggee.targetId) : undefined
  if (!target || !debuggee.targetId) {
    throw new BrowserExtensionApiError(`No ${describeDebuggee(debuggee)}.`)
  }
  return {
    contents: requireCallerTab(caller, target.id).contents,
    name: { targetId: debuggee.targetId }
  }
}

function requireAttachment(caller: BrowserExtensionCaller, debuggee: Debuggee) {
  const { contents } = resolvePage(caller, debuggee)
  const attachment = findDebuggerAttachment(caller.extension.id, contents)
  if (
    !attachment ||
    (debuggee.sessionId !== undefined && !attachment.childSessionIds.has(debuggee.sessionId))
  ) {
    throw new BrowserExtensionApiError(
      `Debugger is not attached to the ${describeDebuggee(debuggee)}.`
    )
  }
  return attachment
}

function assertDebuggableUrl(extensionId: string, contents: Electron.WebContents): void {
  if (!isDebuggableUrl(extensionId, contents.getURL())) {
    throw new BrowserExtensionApiError('Cannot access contents of this page')
  }
}

async function attach(
  caller: BrowserExtensionCaller,
  debuggee: Debuggee,
  version: string
): Promise<void> {
  if (!/^1\.[0-3]$/.test(version)) {
    throw new BrowserExtensionApiError(`Requested protocol version is not supported: ${version}.`)
  }
  const { contents, name } = resolvePage(caller, debuggee)
  assertDebuggableUrl(caller.extension.id, contents)
  const created = await createDebuggerAttachment(caller.extension, caller.session, contents, name, {
    releaseHeldInput: releaseDebuggerHeldInput
  }).catch((error: unknown) => {
    console.warn('[browser-extensions] chrome.debugger could not attach:', error)
    throw new BrowserExtensionApiError(`Cannot attach to the ${describeDebuggee(debuggee)}.`)
  })
  if (!created) {
    throw new BrowserExtensionApiError(
      `Another debugger is already attached to the ${describeDebuggee(debuggee)}.`
    )
  }
}

async function sendCommand(
  caller: BrowserExtensionCaller,
  debuggee: Debuggee,
  method: string,
  params: Record<string, unknown>
): Promise<unknown> {
  const attachment = requireAttachment(caller, debuggee)
  assertDebuggableUrl(caller.extension.id, attachment.contents)
  const access: DebuggerCommandAccess = {
    extensionId: caller.extension.id,
    targetUrl: attachment.contents.getURL(),
    hostPatterns: browserExtensionHostPatternsInSession(caller.extension, caller.session),
    hasCookiesPermission: extensionHasPermission(caller.extension, 'cookies', caller.session)
  }
  // Child-session commands screen against the child target's live URL inside runDebuggerCommand.
  let screenedParams = params
  if (debuggee.sessionId === undefined) {
    const screened = screenDebuggerCommand(access, method, params)
    if (screened.refusal !== null) {
      throw new BrowserExtensionApiError(screened.refusal)
    }
    screenedParams = screened.params
  }
  const assertLive = (): void => {
    if (!isDebuggerAttachmentLive(attachment)) {
      throw new BrowserExtensionApiError('Detached while handling command.')
    }
  }
  const run = async (): Promise<unknown> => {
    assertLive()
    const currentAccess: DebuggerCommandAccess = {
      ...access,
      targetUrl: attachment.contents.getURL()
    }
    const value = await runDebuggerCommand(
      {
        contents: attachment.contents,
        extensionId: caller.extension.id,
        access: currentAccess,
        sessionId: attachment.sessionId,
        childSessionId: debuggee.sessionId,
        heldInputs: attachment.heldInputs,
        isChildSessionAdmitted: (childId) => attachment.childSessionIds.has(childId),
        revokeChildSession: (childId) => attachment.revokeChildSession(childId),
        assertLive
      },
      method,
      screenedParams
    )
    // A screenshot can outlast the grant and show a page the extension may not see.
    assertLive()
    return value
  }
  let result: Promise<unknown>
  if (method.startsWith('Input.')) {
    result = attachment.inputQueue.then(run)
    attachment.inputQueue = result.catch(() => {})
  } else {
    result = run()
  }
  return result.catch((error: unknown) => {
    throw new BrowserExtensionApiError(error instanceof Error ? error.message : String(error))
  })
}

function getTargets(caller: BrowserExtensionCaller) {
  return listBrowserExtensionTabs(caller.session)
    .filter(({ contents }) => isDebuggableUrl(caller.extension.id, contents.getURL()))
    .map(({ contents }) => ({
      type: 'page',
      id: contents.getOrCreateDevToolsTargetId(),
      tabId: contents.id,
      attached: hasDebuggerAttachment(contents),
      title: contents.getTitle(),
      url: contents.getURL()
    }))
}

export function registerDebuggerNamespace(): void {
  registerBrowserExtensionNamespace('debugger', {
    permission: 'debugger',
    methods: {
      attach: defineBrowserExtensionMethod(
        z.tuple([debuggeeSchema, z.string()]),
        (caller, debuggee, version) => attach(caller, debuggee, version)
      ),
      detach: defineBrowserExtensionMethod(z.tuple([debuggeeSchema]), async (caller, debuggee) => {
        const { contents } = requireAttachment(caller, debuggee)
        await detachDebuggerAttachment(caller.extension.id, contents)
      }),
      sendCommand: defineBrowserExtensionMethod(
        z.tuple([debuggeeSchema, z.string(), z.record(z.string(), z.unknown()).nullish()]),
        (caller, debuggee, method, params) => sendCommand(caller, debuggee, method, params ?? {})
      ),
      getTargets: defineBrowserExtensionMethod(z.tuple([]), getTargets)
    },
    events: ['onEvent', 'onDetach']
  })
}
