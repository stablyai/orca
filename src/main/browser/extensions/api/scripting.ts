import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  defineBrowserExtensionMethod,
  registerBrowserExtensionNamespace,
  type BrowserExtensionCaller
} from '../api-runtime/browser-extension-namespace-registry'
import {
  runBrowserExtensionContentScriptMethod,
  type ContentScriptMethod
} from '../api-runtime/browser-extension-content-scripts'
import { applyActiveTabCss, executeActiveTabScript } from './scripting-active-tab'

const scriptSchema = lazyZodSchema(() => z.object({ id: z.string().min(1) }).loose())
const filterSchema = lazyZodSchema(() =>
  z
    .object({ ids: z.array(z.string()) })
    .partial()
    .loose()
)
const withTarget = <T extends z.ZodRawShape>(extra: () => T) =>
  lazyZodSchema(() =>
    z
      .object({
        target: z
          .object({
            tabId: z.number().int().nonnegative(),
            allFrames: z.boolean().optional(),
            frameIds: z.array(z.number().int().nonnegative()).optional(),
            documentIds: z.array(z.string().min(1)).optional()
          })
          .loose(),
        ...extra()
      })
      .loose()
  )
const execSchema = withTarget(() => ({
  files: z.array(z.string().min(1)).optional(),
  funcSource: z.string().optional(),
  args: z.array(z.unknown()).optional(),
  world: z.enum(['MAIN', 'ISOLATED']).optional()
}))
const cssSchema = withTarget(() => ({
  css: z.string().optional(),
  files: z.array(z.string().min(1)).optional(),
  origin: z.enum(['AUTHOR', 'USER']).optional()
}))

function run(caller: BrowserExtensionCaller, method: ContentScriptMethod, args: unknown[]) {
  return runBrowserExtensionContentScriptMethod(
    caller.session,
    caller.browserProfileId,
    caller.extension,
    method,
    args
  )
}

export function registerScriptingNamespaces(): void {
  registerBrowserExtensionNamespace('scripting', {
    permission: 'scripting',
    methods: {
      registerContentScripts: defineBrowserExtensionMethod(
        z.tuple([z.array(scriptSchema)]),
        (caller, scripts) => run(caller, 'registerContentScripts', [scripts])
      ),
      updateContentScripts: defineBrowserExtensionMethod(
        z.tuple([z.array(scriptSchema)]),
        (caller, scripts) => run(caller, 'updateContentScripts', [scripts])
      ),
      unregisterContentScripts: defineBrowserExtensionMethod(
        z.tuple([filterSchema.optional()]),
        (caller, filter) => run(caller, 'unregisterContentScripts', [filter ?? {}])
      ),
      getRegisteredContentScripts: defineBrowserExtensionMethod(
        z.tuple([filterSchema.optional()]),
        (caller, filter) => run(caller, 'getRegisteredContentScripts', filter ? [filter] : [])
      ),
      executeScript: defineBrowserExtensionMethod(z.tuple([execSchema]), executeActiveTabScript),
      insertCSS: defineBrowserExtensionMethod(z.tuple([cssSchema]), (c, i) =>
        applyActiveTabCss(c, i, 'insert')
      ),
      removeCSS: defineBrowserExtensionMethod(z.tuple([cssSchema]), (c, i) =>
        applyActiveTabCss(c, i, 'remove')
      )
    },
    events: []
  })
}
