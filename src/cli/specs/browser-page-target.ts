import type { CommandSpec } from '../discovery/command-spec'

// These open, list or configure pages, so there is no one page to target.
const NOT_PAGE_TARGETED = new Set([
  'browser extension list',
  'browser extension reload',
  'open-url',
  'browser tab list',
  'browser tab current',
  'browser tab create',
  'browser tab profile list',
  'browser tab profile create',
  'browser tab profile rename',
  'browser tab profile delete',
  'browser tab profile set-default',
  'browser identity get',
  'browser identity set',
  'browser cookie sources'
])

// These change the page or its stored state and can check its URL first. `exec` stays out because
// one raw batch can navigate and retarget past any check; settings and tab commands name no resource.
const EXPECT_URL_COMMANDS = new Set([
  'browser back',
  'browser check',
  'browser clear',
  'browser click',
  'browser dblclick',
  'browser dialog accept',
  'browser dialog dismiss',
  'browser download',
  'browser drag',
  'browser eval',
  'browser fill',
  'browser find',
  'browser focus',
  'browser forward',
  'browser goto',
  'browser hover',
  'browser inserttext',
  'browser keypress',
  'browser mouse click',
  'browser mouse down',
  'browser mouse move',
  'browser mouse up',
  'browser mouse wheel',
  'browser reload',
  'browser scroll',
  'browser scrollintoview',
  'browser select',
  'browser select-all',
  'browser storage local clear',
  'browser storage local set',
  'browser storage session clear',
  'browser storage session set',
  'browser type',
  'browser uncheck',
  'browser upload'
])

/** Marks the browser commands that act on one page as taking `--page`, and mutations `--expect-url`. */
export function withBrowserPageTarget(specs: CommandSpec[]): CommandSpec[] {
  return specs.map((spec) => {
    const path = spec.path.join(' ')
    if (NOT_PAGE_TARGETED.has(path)) {
      return spec
    }
    return {
      path: spec.path,
      aliases: spec.aliases,
      retiredPaths: spec.retiredPaths,
      argumentMode: spec.argumentMode,
      destructive: spec.destructive,
      hidden: spec.hidden,
      summary: spec.summary,
      rootHelp: spec.rootHelp,
      usage: spec.usage,
      allowedFlags: EXPECT_URL_COMMANDS.has(path)
        ? [...spec.allowedFlags, 'expect-url']
        : spec.allowedFlags,
      repeatableFlags: spec.repeatableFlags,
      booleanFlags: spec.booleanFlags,
      valueFlags: spec.valueFlags,
      positionalArgs: spec.positionalArgs,
      variadicPositional: spec.variadicPositional,
      examples: spec.examples,
      notes: spec.notes,
      browserPageTarget: true,
      identityFlagRoles: spec.identityFlagRoles
    }
  })
}
