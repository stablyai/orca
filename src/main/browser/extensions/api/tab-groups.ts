import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { matchesChromiumPattern } from '../chromium-match-pattern'
import {
  BrowserExtensionApiError,
  defineBrowserExtensionMethod,
  registerBrowserExtensionNamespace,
  type BrowserExtensionCaller
} from '../api-runtime/browser-extension-namespace-registry'
import {
  TAB_GROUP_COLORS,
  findBrowserExtensionTabGroup,
  listBrowserExtensionTabGroups,
  updateBrowserExtensionTabGroup
} from '../tabs-and-windows/browser-extension-tab-groups'
import {
  requireCallerWindow,
  resolveCallerWindowId
} from '../tabs-and-windows/browser-extension-tab-model'
import { WINDOW_ID_CURRENT } from '../tabs-and-windows/browser-extension-window-model'

const groupIdSchema = lazyZodSchema(() => z.number().int())
const colorSchema = lazyZodSchema(() => z.enum(TAB_GROUP_COLORS))

function requireGroup(caller: BrowserExtensionCaller, groupId: number) {
  const group = findBrowserExtensionTabGroup(caller.session, groupId)
  if (!group) {
    throw new BrowserExtensionApiError(`No group with id: ${groupId}.`)
  }
  return group
}

export function registerTabGroupsNamespace(): void {
  registerBrowserExtensionNamespace('tabGroups', {
    permission: 'tabGroups',
    methods: {
      get: defineBrowserExtensionMethod(z.tuple([groupIdSchema]), (caller, groupId) => ({
        ...requireGroup(caller, groupId)
      })),
      query: defineBrowserExtensionMethod(
        z.tuple([
          z
            .object({
              windowId: z.number().int(),
              title: z.string(),
              color: colorSchema,
              collapsed: z.boolean(),
              shared: z.boolean()
            })
            .partial()
            .optional()
        ]),
        (caller, query = {}) => {
          const windowId =
            query.windowId === WINDOW_ID_CURRENT ? resolveCallerWindowId(caller) : query.windowId
          return listBrowserExtensionTabGroups(caller.session).filter(
            (group) =>
              (windowId === undefined || group.windowId === windowId) &&
              (query.title === undefined || matchesChromiumPattern(group.title, query.title)) &&
              (query.color === undefined || group.color === query.color) &&
              (query.collapsed === undefined || group.collapsed === query.collapsed) &&
              (query.shared === undefined || group.shared === query.shared)
          )
        }
      ),
      update: defineBrowserExtensionMethod(
        z.tuple([
          groupIdSchema,
          z.object({ title: z.string(), color: colorSchema, collapsed: z.boolean() }).partial()
        ]),
        (caller, groupId, changes) =>
          updateBrowserExtensionTabGroup(caller.session, requireGroup(caller, groupId), changes)
      ),
      move: defineBrowserExtensionMethod(
        z.tuple([
          groupIdSchema,
          z.object({ index: z.number().int().min(-1), windowId: z.number().int().optional() })
        ]),
        (caller, groupId, { windowId }) => {
          const group = requireGroup(caller, groupId)
          if (
            windowId !== undefined &&
            requireCallerWindow(caller, windowId).window.id !== group.windowId
          ) {
            throw new BrowserExtensionApiError('Orca cannot move a tab group to another window')
          }
          // Why unsupported: Orca's tab order lives in the renderer's workspace model, which main cannot reorder.
          throw new BrowserExtensionApiError('Orca cannot move tab groups')
        }
      )
    },
    events: ['onCreated', 'onUpdated', 'onRemoved', 'onMoved']
  })
}
