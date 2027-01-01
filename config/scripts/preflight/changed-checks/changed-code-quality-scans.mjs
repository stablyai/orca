import {
  DESIGN_SYSTEM_CONFIG,
  REACT_DOCTOR_CONFIG,
  selectDesignSystemFiles,
  selectReactDoctorFiles
} from './changed-code-quality-scan-files.mjs'
import { JS_PLUGINS_CONFIG } from './secondary-scan-directive-pattern.mjs'

export const EMPTY_BLOCK_CODE = 'eslint(no-empty)'

// CI accepts these on old lines, so only added lines must be free of them.
export const ADDED_LINES_ONLY = new Set([
  EMPTY_BLOCK_CODE,
  'typescript(consistent-type-assertions)'
])

// `wholeFileIn`: the folders where CI allows no finding at all, so one on an untouched line fails there too.
export const OXLINT_SCANS = [
  {
    // Leave config discovery enabled so mobile’s nested config can disable root rules.
    label: 'code quality',
    args: ['--report-unused-disable-directives-severity', 'warn']
  },
  {
    // Keep JS plugins in gates: transferring every AST to Node slows the default native scan.
    label: 'JS plugins',
    wholeFileIn: /^(?:src|config|tests|mobile|native|cloud|\.github)\//,
    args: ['--config', JS_PLUGINS_CONFIG]
  },
  {
    label: 'casts, imports and focused plugins',
    wholeFileIn: /^(?:src|config|tests|mobile|cloud)\//,
    args: ['--config', 'config/oxlint-changed-plugins.json']
  },
  {
    // Files outside the root tsconfig projects can lose Node's types when linted without the rest of the repo.
    label: 'type-aware code quality',
    wholeFileIn: /^src\/(?:main|preload|renderer|shared)\//,
    args: ['--type-aware', '--config', 'config/oxlint-code-quality-type-aware.json']
  },
  {
    label: 'React Doctor',
    selectFiles: selectReactDoctorFiles,
    args: ['--config', REACT_DOCTOR_CONFIG, '--report-unused-disable-directives-severity', 'warn']
  },
  {
    // The design-system config enables rules only for non-test renderer TSX files.
    label: 'design system',
    selectFiles: selectDesignSystemFiles,
    args: ['--config', DESIGN_SYSTEM_CONFIG]
  }
]
