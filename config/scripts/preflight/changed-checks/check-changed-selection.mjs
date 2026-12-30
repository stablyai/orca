import path from 'node:path'
import { KEY_LITERAL_RE } from '../../localization/catalog-validation/verify-localization-catalog-sources.mjs'
import { affectsLocalizationExtraction } from '../../localization/extraction-policy/localization-extraction-change-scope.mjs'
import { classifyPrJobs } from '../../workflow/source-routing/pr-code-change-scope.mjs'
import {
  listRatchetScripts,
  MAIN_BLOCKING_RATCHETS
} from '../../static-analysis/ratchet-runner/run-ratchets.mjs'
import { splitUnitTestInputs } from './check-changed-direct-tests.mjs'

// Any of these can change what every check reports, so they select all of them.
const SELECT_ALL_FILES = new Set(['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'])
const SELECT_ALL_PREFIXES = [
  'config/scripts/check-changed',
  'config/scripts/preflight/changed-checks/check-changed',
  'config/scripts/pr-code-change-scope',
  'config/scripts/workflow/source-routing/pr-code-change-scope'
]

// Only the Node project includes main and shared unit tests.
const NODE_UNIT_TEST = /^src\/(?:main|shared)\/.*\.test\.ts$/

const SCRIPT_SOURCE = /\.[cm]?[jt]sx?$/
const SOURCE_ROOTS = ['src/', 'mobile/', 'tests/', 'config/']
const TEST_FILE = /\.(?:test|spec|e2e|bench)\.[cm]?[jt]sx?$/
const LOCALES = 'src/renderer/src/i18n/'
const CLONE_RESULT_CACHE = 'config/scripts/static-analysis/clone-result-cache/'
const PREFER_PINNED_BUN = { runtime: 'bun', fallback: 'node' }

const MAIN_BLOCKING_GRAPH_INPUTS = [
  'src/main/',
  'src/shared/',
  'src/preload/',
  'src/packages/',
  'src/cli/',
  LOCALES,
  'cloud/packages/',
  'tsconfig.json',
  'config/build-plugins/',
  'config/main-blocking-worker-entries.json',
  'config/scripts/static-analysis/module-requests/',
  'config/scripts/static-analysis/process-boundaries/main-blocking-source-paths.mjs',
  'config/scripts/static-analysis/process-boundaries/test-only-source-path.mjs',
  'config/scripts/static-analysis/ratchet-baseline/',
  'config/scripts/static-analysis/ratchet-runner/',
  'config/scripts/static-analysis/tree-snapshot/',
  'config/scripts/workspace/source-exports/',
  'config/scripts/workspace/source-imports/'
]

const rendererScript = (file) => file.startsWith('src/renderer/src/') && SCRIPT_SOURCE.test(file)

// Ratchets default to SOURCE_ROOTS; list narrower inputs only where a scan is clearly scoped.
const RATCHET_INPUTS = {
  'check-area-direction-ratchet.mjs': ['src/', 'mobile/'],
  'check-cloud-file-size-ratchet.mjs': ['cloud/', '.oxlintrc.json'],
  'check-compat-tag-ratchet.mjs': ['src/', 'mobile/', 'cloud/'],
  'check-e2e-typecheck-ratchet.mjs': ['tests/', 'config/tsconfig.e2e.json'],
  'check-focus-read-ratchet.mjs': [rendererScript, 'src/shared/'],
  'check-host-list-render-ratchet.mjs': [rendererScript],
  'check-id-only-store-write-ratchet.mjs': ['src/main/persistence/'],
  'check-ipc-rpc-twin-ratchet.mjs': [
    'src/preload/',
    'src/main/runtime/rpc/callers/declared-rpc-callers.generated.ts'
  ],
  'check-layout-writer-ratchets.mjs': ['src/main/', rendererScript],
  // All three use the same event-loop import graph to exclude worker-only code.
  'check-main-blocking-api-ratchet.mjs': MAIN_BLOCKING_GRAPH_INPUTS,
  'check-main-blocking-helper-ratchet.mjs': MAIN_BLOCKING_GRAPH_INPUTS,
  'check-main-sync-fs-ratchet.mjs': MAIN_BLOCKING_GRAPH_INPUTS,
  'check-main-sync-spawn-ratchet.mjs': [
    'src/main/',
    'src/shared/',
    'src/preload/',
    'config/main-blocking-worker-entries.json',
    'config/scripts/static-analysis/process-boundaries/main-blocking-source-paths.mjs'
  ],
  'check-method-missing-ratchet.mjs': ['src/', 'mobile/src/'],
  'check-mobile-react-compiler-hazard-ratchet.mjs': [
    'mobile/app/',
    'mobile/src/',
    'mobile/web-entry/'
  ],
  'check-older-host-reply-ratchet.mjs': ['src/shared/'],
  'check-react-compiler-compat-ratchet.mjs': ['src/renderer/src/'],
  'check-recurring-timer-ratchet.mjs': ['src/main/', rendererScript, 'src/shared/', 'src/cli/'],
  'check-relative-shared-import-ratchet.mjs': ['src/'],
  'check-render-write-ratchet.mjs': [rendererScript, 'mobile/src/'],
  'check-render-path-translate-ratchet.mjs': [rendererScript],
  'check-repo-host-read-ratchet.mjs': ['src/cli/', 'src/main/', 'src/shared/'],
  'check-runtime-electron-ratchet.mjs': ['src/main/', 'src/cli/', 'src/shared/'],
  'check-runtime-shortcut-name-ratchet.mjs': [
    'src/main/runtime/',
    'config/runtime-shortcut-name-baseline.txt'
  ],
  'check-agent-status-map-ratchet.mjs': [rendererScript, 'tests/'],
  'check-tab-map-seam-ratchet.mjs': ['src/renderer/src/'],
  'check-terminal-parking-ownership-ratchet.mjs': ['src/renderer/src/'],
  'check-unproven-pty-retirement-ratchet.mjs': ['src/main/'],
  'check-unused-export-ratchet.mjs': [
    (file) =>
      matchesInput(file, SOURCE_ROOTS) &&
      (SCRIPT_SOURCE.test(file) || file.endsWith('/package.json'))
  ],
  // Scans cloud/ as well as the default roots.
  'check-vague-module-name-ratchet.mjs': [...SOURCE_ROOTS, 'cloud/'],
  'check-raw-tab-list-read-ratchet.mjs': [
    'src/main/runtime/',
    'src/main/orcad/',
    'config/raw-tab-list-read-baseline.txt'
  ],
  'check-whole-hot-map-selector-ratchet.mjs': [
    'src/renderer/src/',
    'config/oxlint-plugins/app-store-performance.mjs',
    'config/oxlint-plugins/app-store-hot-map-rule.mjs',
    'config/oxlint-plugins/app-store-key-hooks-rules.mjs',
    'config/oxlint-whole-hot-map-ratchet.json'
  ],
  'check-zod-prefer-lazy-ratchet.mjs': [
    'src/main/',
    'src/shared/',
    'config/oxlint-plugins/zod-prefer-lazy-schema.mjs',
    'config/oxlint-zod-prefer-lazy-ratchet.json'
  ],
  'check-workspace-record-read-ratchet.mjs': [rendererScript],
  'check-whole-workspace-map-walk-ratchet.mjs': [
    'src/renderer/src/',
    'config/whole-workspace-map-walk-baseline.txt'
  ],
  'check-person-workspace-key-check-ratchet.mjs': [
    rendererScript,
    'config/person-workspace-key-check-baseline.txt'
  ],
  'check-worktree-id-composer-ratchet.mjs': ['src/', 'mobile/src/']
}

// The catalog and coverage scanners both exclude .test and .spec source files.
function localizationSources(...prefixes) {
  return (files) =>
    files.some(
      (file) => matchesInput(file, prefixes) && !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file)
    )
}

// The lint-only verifiers from package.json `lint`, keyed to the inputs they read. A check also
// runs when its own script changes.
export const VERIFY_CHECKS = [
  {
    name: 'rpc params catalog',
    args: [
      'config/scripts/plugin-authoring/rpc-catalog/generate-rpc-params-catalog.mjs',
      '--check'
    ],
    productOnly: true,
    inputs: ['src/main/runtime/rpc/', 'src/shared/']
  },
  {
    name: 'acp protocol',
    args: ['config/scripts/acp/generate-protocol.mjs', '--check'],
    inputs: ['src/main/acp/generated/', 'config/scripts/acp/']
  },
  {
    name: 'bundled skill guides',
    args: ['config/scripts/skills/bundle-generation/generate-bundled-skill-guides.mjs', '--check'],
    inputs: [
      'skills/',
      'src/cli/skills/guides/',
      'src/cli/skills/stubs/',
      'config/scripts/skill-stub-composition',
      'config/scripts/skills/bundle-generation/skill-stub-composition'
    ]
  },
  {
    name: 'skill bundle manifest',
    args: ['config/scripts/skills/bundle-generation/generate-skill-bundle-manifest.mjs'],
    inputs: ['skills/', 'resources/skills/']
  },
  {
    name: 'localization catalogs',
    runtime: 'bun',
    args: ['config/scripts/localization/catalog-validation/verify-localization-catalogs.mjs'],
    matches: localizationSources('src/renderer/', 'src/shared/'),
    inputs: [
      LOCALES,
      'config/scripts/verify-localization-catalog',
      'config/scripts/localization/catalog-validation/verify-localization-catalog',
      CLONE_RESULT_CACHE
    ]
  },
  {
    name: 'localization coverage',
    runtime: 'bun',
    args: [
      'config/scripts/localization/source-extraction/audit-localization-coverage.mjs',
      '--check'
    ],
    matches: localizationSources('src/renderer/src/', 'src/shared/bots/', 'src/shared/composio/'),
    inputs: [
      'config/localization-coverage-allowlist.json',
      LOCALES,
      'config/scripts/localization/source-extraction/audit-localization-coverage',
      'config/scripts/localization/source-extraction/cached-localization-candidates',
      CLONE_RESULT_CACHE,
      'config/scripts/localization/source-extraction/localization-visible-object-keys',
      'config/scripts/localization/source-extraction/localization-ast-queries',
      'config/scripts/localization/source-extraction/localization-coded-copy-rules'
    ]
  },
  {
    name: 'startup and worktree localization coverage',
    runtime: 'bun',
    args: [
      'config/scripts/localization/source-extraction/audit-localization-coverage.mjs',
      '--check',
      '--native-dialog-fields',
      '--source-root',
      'src/main/startup',
      '--source-root',
      'src/shared/worktree',
      '--allowlist',
      'config/startup-worktree-localization-allowlist.json'
    ],
    matches: localizationSources('src/main/startup/', 'src/shared/worktree/'),
    inputs: [
      'config/scripts/localization/source-extraction/audit-localization-coverage',
      'config/scripts/localization/source-extraction/cached-localization-candidates',
      CLONE_RESULT_CACHE,
      'config/scripts/localization/source-extraction/localization-visible-object-keys',
      'config/scripts/localization/source-extraction/localization-ast-queries',
      'config/scripts/localization/source-extraction/localization-coded-copy-rules',
      'config/startup-worktree-localization-allowlist.json'
    ]
  },
  {
    name: 'mobile localization',
    runtime: 'bun',
    args: ['config/scripts/localization/catalog-validation/verify-mobile-localization.mjs'],
    matches: localizationSources('mobile/app/', 'mobile/src/', 'mobile/web-entry/'),
    inputs: [
      CLONE_RESULT_CACHE,
      'mobile/app.json',
      'mobile/locales/',
      'src/shared/i18n/ui-locale',
      'config/scripts/verify-mobile-localization',
      'config/scripts/localization/catalog-validation/verify-mobile-localization',
      'config/scripts/verify-localization-',
      'config/scripts/localization/catalog-validation/verify-localization-',
      'config/scripts/localization/source-extraction/verify-localization-',
      'config/scripts/generate-runtime-required-english-catalog',
      'config/scripts/localization/catalog-validation/generate-runtime-required-english-catalog',
      'config/scripts/localization-surfaces',
      'config/scripts/localization/catalog-validation/localization-surfaces'
    ]
  },
  {
    name: 'mobile localization coverage',
    runtime: 'bun',
    args: [
      'config/scripts/localization/source-extraction/audit-localization-coverage.mjs',
      '--check',
      '--source-root',
      'mobile/app',
      '--source-root',
      'mobile/src',
      '--source-root',
      'mobile/web-entry',
      '--allowlist',
      'config/mobile-localization-coverage-allowlist.json'
    ],
    matches: localizationSources('mobile/app/', 'mobile/src/', 'mobile/web-entry/'),
    inputs: [
      'config/mobile-localization-coverage-allowlist.json',
      'config/scripts/audit-localization-coverage',
      'config/scripts/localization/source-extraction/audit-localization-coverage',
      'config/scripts/localization/source-extraction/cached-localization-candidates',
      CLONE_RESULT_CACHE,
      'config/scripts/localization/source-extraction/localization-visible-object-keys',
      'config/scripts/localization/source-extraction/localization-ast-queries',
      'config/scripts/localization/source-extraction/localization-coded-copy-rules'
    ]
  },
  {
    // CI's predicate, narrowed locally to sources with translation evidence.
    name: 'localization extraction',
    ...PREFER_PINNED_BUN,
    args: [
      'config/scripts/localization/source-extraction/verify-localization-extraction.mjs',
      '--changed-only'
    ],
    matches: (files, { readVersions }) => {
      const evidence = translationEvidence(readVersions)
      return files.some(
        (file) => affectsLocalizationExtraction([file]) && evidence.mayChangeExtractedKeys(file)
      )
    }
  },
  {
    name: 'reliability gates',
    args: ['config/scripts/static-analysis/reliability-policy/check-reliability-gates.mjs'],
    inputs: ['config/reliability-gates.jsonc']
  },
  {
    name: 'node runtime pin',
    args: ['config/scripts/node-runtime/pin-policy/check-node-runtime-pin.mjs'],
    inputs: [
      'src/shared/node-runtime/node-runtime-pin',
      'config/scripts/node-dist-archive-name',
      'config/scripts/node-runtime/archive-identity/node-dist-archive-name'
    ]
  },
  {
    name: 'test file runners',
    args: ['config/scripts/ci/unit-selection/check-test-file-runners.mjs'],
    inputs: [
      'config/scripts/ci/unit-selection/dependency-graph/ci-unit-files.mjs',
      'config/scripts/node-server/qualification/node-server-test-paths.mjs',
      'tests/playwright.config.ts',
      'mobile/vitest.config.ts',
      CLONE_RESULT_CACHE
    ],
    matches: (files) =>
      files.some((file) => TEST_FILE.test(file) || /vitest[^/]*\.config/.test(file))
  },
  {
    name: 'mobile shared dependency versions',
    args: [
      'config/scripts/package-manager/lockfile-contracts/check-mobile-shared-dependency-versions.mjs'
    ],
    inputs: ['mobile/package.json', 'mobile/pnpm-lock.yaml']
  },
  {
    name: 'readme local links',
    args: ['config/scripts/static-analysis/repository-layout/check-readme-local-links.mjs'],
    // A code move can orphan a path the guides name.
    inputs: [
      ...SOURCE_ROOTS,
      'README.md',
      'docs/readme/',
      'docs/ARCHITECTURE.md',
      'docs/GLOSSARY.md',
      '.github/CONTRIBUTING.md'
    ]
  },
  {
    // Compiles Tailwind (~1.5s), so it runs only for inputs that can change the emitted CSS.
    name: 'compiled :has() restyle scope',
    ...PREFER_PINNED_BUN,
    args: ['config/scripts/static-analysis/renderer-styles/check-has-restyle-scope.mjs'],
    inputs: ['electron.vite.config.ts'],
    matches: (files) =>
      files.some((file) => /^src\/(?:renderer\/.*\.(?:css|tsx?)|shared\/.*\.css)$/.test(file))
  },
  {
    name: 'import boundaries',
    runtime: 'bun',
    args: ['config/scripts/static-analysis/process-boundaries/check-import-boundaries.mjs'],
    inputs: [...SOURCE_ROOTS, 'config/process-host-direct-import-baseline.txt']
  },
  {
    name: 'dead design-system classes',
    oxlint: ['--config', 'config/oxlint-dead-classes.json'],
    oxlintRoot: 'src/renderer',
    // Each file is judged alone, against class names these define.
    wholeTreeInputs: /\.css$|(?:^|\/)components\.json$|^config\/|package\.json$|^pnpm-/,
    inputs: ['src/renderer/', 'config/oxlint-dead-classes.json', 'components.json'],
    matches: (files) => files.some((file) => /^src\/.*\.css$/.test(file))
  }
]

const TRANSLATION_USE = /\b(?:t|translate\w*)\s*\(|useTranslation|i18n|searchKeywords/
// A plain string constant may be a namespace that an unchanged consumer passes to useTranslation.
const STRING_CONSTANT = /^\s*(?:export\s+)?(?:const\s+[^=\n]+=|default\b)\s*['"`].*$/gm

function flattenCatalogKeys(value, prefix = '', keys = new Set()) {
  if (typeof value === 'string') {
    keys.add(prefix)
    keys.add(prefix.replace(/_(?:zero|one|two|few|many|other)$/, ''))
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      flattenCatalogKeys(child, prefix ? `${prefix}.${key}` : key, keys)
    }
  }
  return keys
}

// Why: extraction re-parses all of src/ (~30 CPU seconds); a source that names no translation API before or
// after, and the same catalog keys and string constants in both, cannot move its result. CI still runs it.
function translationEvidence(readVersions) {
  let catalogKeys
  const catalogKeysNamed = (text) => {
    if (catalogKeys === undefined) {
      const english = readVersions(`${LOCALES}locales/en.json`)[0]
      try {
        catalogKeys = english === null ? null : flattenCatalogKeys(JSON.parse(english))
      } catch {
        catalogKeys = null
      }
    }
    const literals = [...text.matchAll(KEY_LITERAL_RE)].map((match) => match[1])
    return catalogKeys === null ? literals : literals.filter((key) => catalogKeys.has(key))
  }
  return {
    mayChangeExtractedKeys(file) {
      if (!file.startsWith('src/') || !SCRIPT_SOURCE.test(file) || !readVersions) {
        return true
      }
      const versions = readVersions(file).map((text) => text ?? '')
      if (versions.some((text) => TRANSLATION_USE.test(text))) {
        return true
      }
      const [now, base] = versions.map((text) =>
        JSON.stringify([
          [...new Set(catalogKeysNamed(text))].sort(),
          (text.match(STRING_CONSTANT) ?? []).map((line) => line.trim()).sort()
        ])
      )
      return now !== base
    }
  }
}

// Projects of run-typecheck-projects-in-parallel.mjs and the source trees whose types reach them.
const TYPECHECK_INPUTS = [
  {
    config: 'config/tsconfig.node.json',
    inputs: [
      'src/main/',
      'src/preload/',
      'src/shared/',
      'src/renderer/',
      'src/cli/',
      'src/wsl-guest/',
      'config/'
    ]
  },
  {
    config: 'config/tsconfig.tc.web.json',
    inputs: ['src/renderer/', 'src/preload/', 'src/shared/', 'src/main/']
  },
  { config: 'config/tsconfig.cli.json', inputs: ['src/cli/', 'src/shared/', 'src/main/'] },
  {
    config: 'config/tsconfig.tc.bot-evals.json',
    inputs: ['src/cli/', 'src/shared/', 'src/main/', 'cloud/packages/connector-contract/']
  },
  {
    config: 'src/packages/process-host/tsconfig.test.json',
    inputs: ['src/packages/process-host/']
  }
]
const TYPECHECK_ALL_PREFIXES = ['src/packages/', 'src/types/', 'config/tsconfig', 'tsconfig.json']
// JSON reaches the type graph only through src/ imports (resolveJsonModule).
const isTypedSource = (file) =>
  /\.[cm]?tsx?$/.test(file) || (file.startsWith('src/') && file.endsWith('.json'))

function matchesInput(file, inputs) {
  return inputs.some((input) => (typeof input === 'string' ? file.startsWith(input) : input(file)))
}

// A script's stem also matches its tests and sibling modules (`verify-localization-catalog*`).
function ownScriptStem(check) {
  return check.args?.[0].replace(/\.mjs$/, '')
}

export function selectTypecheckProjects(files) {
  if (
    files.some((file) => SELECT_ALL_FILES.has(file) || matchesInput(file, TYPECHECK_ALL_PREFIXES))
  ) {
    return TYPECHECK_INPUTS.map(({ config }) => config)
  }
  const typed = files.filter(isTypedSource)
  const otherInputs = typed.filter((file) => !NODE_UNIT_TEST.test(file))
  return TYPECHECK_INPUTS.filter(({ config, inputs }) => {
    const candidates = config === 'config/tsconfig.node.json' ? typed : otherInputs
    return candidates.some((file) => matchesInput(file, inputs))
  }).map(({ config }) => config)
}

// These scans exclude main and shared unit tests from their inputs.
const PRODUCT_RATCHETS = new Set([
  'check-area-direction-ratchet.mjs',
  'check-render-write-ratchet.mjs',
  'check-bot-card-field-reader-ratchet.mjs',
  'check-compat-tag-ratchet.mjs',
  'check-direct-link-open-ratchet.mjs',
  'check-focus-read-ratchet.mjs',
  'check-folder-cycle-ratchet.mjs',
  'check-hand-typed-rpc-reply-ratchet.mjs',
  'check-layout-writer-ratchets.mjs',
  'check-main-sync-spawn-ratchet.mjs',
  'check-memo-translate-subscription-ratchet.mjs',
  'check-method-missing-ratchet.mjs',
  'check-raw-tab-list-read-ratchet.mjs',
  'check-recurring-timer-ratchet.mjs',
  'check-repo-host-read-ratchet.mjs',
  'check-runtime-shortcut-name-ratchet.mjs',
  'check-unproven-pty-retirement-ratchet.mjs',
  'check-worktree-id-composer-ratchet.mjs',
  'check-zod-prefer-lazy-ratchet.mjs'
])
const FILE_COUNT_RATCHETS = [
  'check-layout-writer-ratchets.mjs',
  'check-render-path-translate-ratchet.mjs'
]
const CLONE_CACHED_RATCHETS = [
  ...FILE_COUNT_RATCHETS,
  ...MAIN_BLOCKING_RATCHETS,
  'check-mobile-react-compiler-hazard-ratchet.mjs',
  'check-older-host-reply-ratchet.mjs',
  'check-react-compiler-compat-ratchet.mjs',
  'check-render-write-ratchet.mjs',
  'check-unused-export-ratchet.mjs',
  'check-whole-hot-map-selector-ratchet.mjs',
  'check-zod-prefer-lazy-ratchet.mjs'
]

// Shared analysis modules select every ratchet built on them.
const RATCHET_SHARED_MODULES = {
  'config/scripts/static-analysis/process-boundaries/gated-call-use-collector.mjs': [
    ...MAIN_BLOCKING_RATCHETS,
    'check-main-sync-spawn-ratchet.mjs',
    'check-recurring-timer-ratchet.mjs'
  ],
  ...Object.fromEntries(
    [
      'event-loop-source-facts.mjs',
      'event-loop-source-text.mjs',
      'main-blocking-declarations.mjs',
      'main-blocking-import-graph.mjs'
    ].map((module) => [
      `config/scripts/static-analysis/process-boundaries/${module}`,
      [...MAIN_BLOCKING_RATCHETS]
    ])
  ),
  ...Object.fromEntries(
    ['repo-import-graph.mjs', 'repo-source-resolver.mjs', 'source-import-scan.mjs'].map(
      (module) => [
        `config/scripts/static-analysis/process-boundaries/${module}`,
        [...MAIN_BLOCKING_RATCHETS, 'check-runtime-electron-ratchet.mjs']
      ]
    )
  ),
  'config/scripts/static-analysis/process-boundaries/main-blocking-helper-propagation.mjs': [
    'check-main-blocking-helper-ratchet.mjs'
  ],
  'config/scripts/static-analysis/process-boundaries/sqlite-call-use-collector.mjs': [
    'check-main-blocking-api-ratchet.mjs',
    'check-main-blocking-helper-ratchet.mjs'
  ],
  'config/scripts/static-analysis/ratchets/react-compiler/mobile-module-graph.mjs': [
    'check-mobile-react-compiler-hazard-ratchet.mjs',
    'check-render-write-ratchet.mjs'
  ],
  'config/scripts/static-analysis/ratchets/react-compiler/react-compiler-render-ownership-hazards.mjs':
    ['check-mobile-react-compiler-hazard-ratchet.mjs'],
  'config/scripts/static-analysis/ratchets/react-compiler/react-compiler-hazards.mjs': [
    'check-mobile-react-compiler-hazard-ratchet.mjs',
    'check-react-compiler-compat-ratchet.mjs'
  ],
  'config/scripts/static-analysis/clone-result-cache/clone-result-cache.mjs': CLONE_CACHED_RATCHETS,
  'config/scripts/static-analysis/clone-result-cache/analysis-signature.mjs': CLONE_CACHED_RATCHETS,
  'config/scripts/static-analysis/clone-result-cache/cached-file-counts.mjs': FILE_COUNT_RATCHETS,
  'config/scripts/static-analysis/structural-scan/indexed-file-scan.mjs': [
    'check-whole-hot-map-selector-ratchet.mjs',
    'check-zod-prefer-lazy-ratchet.mjs'
  ],
  'config/scripts/static-analysis/structural-scan/cached-oxlint-counts.mjs': [
    'check-whole-hot-map-selector-ratchet.mjs',
    'check-zod-prefer-lazy-ratchet.mjs'
  ],
  'config/scripts/static-analysis/ratchets/react-compiler/react-compiler-facts-cache.mjs': [
    'check-react-compiler-compat-ratchet.mjs'
  ],
  'config/scripts/static-analysis/ratchets/react-compiler/react-compiler-file-facts.mjs': [
    'check-react-compiler-compat-ratchet.mjs'
  ],
  'config/react-compiler-uncompiled-files.txt': ['check-react-compiler-compat-ratchet.mjs'],
  'config/scripts/localization/reactive-translate/render-path-translate.mjs': [
    'check-mobile-react-compiler-hazard-ratchet.mjs',
    'check-render-write-ratchet.mjs',
    'check-render-path-translate-ratchet.mjs'
  ]
}

function listRatchetChecks(scriptsDir) {
  const scripts = new Map(listRatchetScripts(scriptsDir).map((file) => [path.basename(file), file]))
  // Local lint runs these outside run-ratchets.mjs.
  scripts.set(
    'check-main-sync-spawn-ratchet.mjs',
    'static-analysis/process-boundaries/check-main-sync-spawn-ratchet.mjs'
  )
  scripts.set(
    'check-flaky-test-pattern-ratchet.mjs',
    'static-analysis/ratchets/test-quality/check-flaky-test-pattern-ratchet.mjs'
  )
  return [...scripts]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([script, file]) => ({
      name: script.replace(/^check-|\.mjs$/g, ''),
      args: [`config/scripts/${file.split(path.sep).join('/')}`],
      inputs: RATCHET_INPUTS[script] ?? SOURCE_ROOTS,
      productOnly: PRODUCT_RATCHETS.has(script),
      matches: (files) =>
        files.some(
          (file) =>
            /^config\/[^/]+-baseline\.txt$/.test(file) ||
            RATCHET_SHARED_MODULES[file]?.includes(script)
        )
    }))
}

function isSelected(check, files, context) {
  const stem = ownScriptStem(check)
  return (
    (stem !== undefined && files.some((file) => file.startsWith(stem))) ||
    files.some(
      (file) =>
        matchesInput(file, check.inputs ?? []) && !(check.productOnly && NODE_UNIT_TEST.test(file))
    ) ||
    (check.matches?.(files, context) ?? false)
  )
}

/** Decides which checks a set of changed paths needs; CI's classifier gates the expensive jobs. */
export function planChangedChecks(files, { scriptsDir, listDirectory, readVersions }) {
  const jobs = classifyPrJobs(files)
  const selectAll = files.some(
    (file) => SELECT_ALL_FILES.has(file) || matchesInput(file, SELECT_ALL_PREFIXES)
  )
  const checks = [...listRatchetChecks(scriptsDir), ...VERIFY_CHECKS]
  return {
    staticAnalysis: jobs.static_analysis,
    typecheckProjects: jobs.typecheck ? selectTypecheckProjects(files) : [],
    unitTests: jobs.test
      ? splitUnitTestInputs(files, listDirectory)
      : { related: [], colocated: [] },
    checks: jobs.static_analysis
      ? checks.filter((check) => selectAll || isSelected(check, files, { readVersions }))
      : []
  }
}
