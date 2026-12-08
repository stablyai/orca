// Test-only layout-owner and E2E seam symbols that must never appear in shipped production JS
// (out/main, out/preload, out/renderer, and the orcad server bundle).
// Whenever you add a new test-only seam, oracle, observer, or E2E hook, add its identifier and
// a distinctive string literal or global property name here so CI proves it stays folded out.
//
// Intentionally excluded: ORCA_E2E_USER_DATA_DIR (by design, mirrors configureDevUserDataPath so
// packaged builds launched against an isolated profile read layout-owner-mode from that profile).

export const PRODUCTION_TEST_SEAM_SYMBOLS = [
  // Main & shared layout cache oracle gate, env vars, error type, and check names
  // (layout-cache-oracle-gate.ts, layout-cache-oracle-diff.ts, sliced-command-load-oracle.ts,
  //  partition-reload-oracle.ts, terminal-surface-oracle.ts)
  'ORCA_LAYOUT_CACHE_ORACLE',
  'ORCA_LAYOUT_CACHE_ORACLE_LOG',
  'LayoutCacheOracleError',
  'isLayoutCacheOracleError',
  'isMainLayoutCacheOracleEnabled',
  'failMainLayoutCacheOracle',
  'runWithSlicedOracle',
  'verifySlicedCommandChange',
  'verifySlicedWindowViewMerge',
  'verifyPartialPartitionReload',
  'verifyLayoutStreamState',
  'captureShownForOracle',
  'window-save-view-slice',
  'partition-partial-reload',
  'layout-stream-projection',
  'main-owned-session-rows',
  'main-surface-republish',
  'compose-main-terminal-surfaces',
  'session-title-surfaces-cache',

  // Renderer cache oracle gate, globals, openFiles/unshown checks, and frame-apply observer
  // (renderer-open-files-oracle-harness.ts, renderer-layout-cache-oracle-harness.ts,
  //  workspace-layout-frame-apply-observer.ts)
  '__orcaLayoutCacheOracleErrors',
  'isRendererLayoutCacheOracleEnabled',
  'failRendererLayoutCacheOracle',
  'verifyOpenFilesLazyScan',
  'verifyShownOutsideOracle',
  'verifyShownEditorEntityOutsideOracle',
  'verifyPaneTreeRedrawOwnersOracle',
  'verifyRendererFrameApply',
  'renderer-open-files-lazy-scan',
  'renderer-shown-outside-index',
  'renderer-shown-editor-entity-outside-index',
  'renderer-pane-tree-redraw-owners',
  'renderer-unshown-tracking',
  'renderer-frame-apply',
  'renderer-frame-provenance',
  'verifyFrameWriteProvenance',
  // Per-write memo oracles (renderer-memo-oracles.ts)
  'verifyMemoizedView',
  'verifyMemoizedHostRouting',
  'window-view-memo',
  'host-routing-memo',
  'notifyLayoutFrameApplied',
  'observeLayoutFrameApply',
  'layoutFrameApplyObserver',

  // Main layout stream frame observer & DEV_BUILD_CHECK
  // (workspace-layout-frame-observer.ts, workspace-layout-frame-model-check.ts)
  'logLayoutFrameModelErrors',
  'layoutFrameModelErrors',
  'observeWorkspaceLayoutFrames',
  'workspaceLayoutFrameObserver',
  'observeWorkspaceLayoutPartitionReads',
  'workspaceLayoutPartitionReadObserver',
  'a layout frame does not match main',
  'differs from a fresh projection',

  // Bind-first registration test/dev assertion (bind-first-registration.ts)
  'pane_unbound_at_registration',
  'assertPaneBoundAtRegistration',

  // Published session freeze & save-baseline JSON check
  // (published-workspace-session-freeze.ts, workspace-session-save-baseline.ts)
  'freezePublishedWorkspaceSession',
  'recordEntryJson',
  'was edited in place; replace it or clear the save baseline',

  // Renderer E2E globals & browser creation fault hook
  // (local-layout-stream-e2e-end.ts, server-layout-frames.ts, web-runtime-browser-creation-e2e-fault.ts)
  '__endLocalLayoutStreamE2E',
  '__isFrameDrawnServerWorkspaceE2E',
  '__webRuntimeBrowserCreationFault',
  'e2e_forced_inventory_rpc_failure',
  'E2E forced browser capability rejection',
  'E2E forced session-tabs reconciliation timeout',

  // Darwin socket owner E2E helper override (darwin-socket-owner-helper.ts)
  'ORCA_E2E_SOCKET_OWNER_HELPER',

  // E2E harness helpers (tests/layout-owner-e2e/helpers/window-tab-main-start-harness.ts)
  'delayWindowTabTerminalCreate',
  'refuseWindowTabCreate',

  // Test doubles, fixtures & _reset*ForTests helpers
  'layoutApplyTestDouble',
  'setupMainOwnedWorkspace',
  'setupLayoutOwnerRuntime',
  'setDarwinSocketOwnerHelperPathForTests',
  '_resetPendingTabFactsForTests',
  '_resetPendingTabsForTests',
  '_resetContentRekeysForTests',
  '_resetLayoutFramePositionForTests',
  'resetPaneStartOwnersForTests'
]
