import type { FileProtectionRule } from './file-protection-rules'

export const DEFAULT_FILE_PROTECTION_RULES: readonly FileProtectionRule[] = [
  {
    id: 'builtin-allow-env-example',
    pattern: '**/.env.example',
    mode: 'allow',
    enabled: true,
    builtIn: true,
    description: 'Template env file (safe schema reference)'
  },
  {
    id: 'builtin-allow-env-sample',
    pattern: '**/.env.sample',
    mode: 'allow',
    enabled: true,
    builtIn: true,
    description: 'Sample env file (safe schema reference)'
  },
  {
    id: 'builtin-allow-env-template',
    pattern: '**/.env.template',
    mode: 'allow',
    enabled: true,
    builtIn: true,
    description: 'Template env file (safe schema reference)'
  },
  {
    id: 'builtin-allow-env-dist',
    pattern: '**/.env.dist',
    mode: 'allow',
    enabled: true,
    builtIn: true,
    description: 'Distribution template env file (safe schema reference)'
  },
  {
    id: 'builtin-hard-env-prod',
    pattern: '**/.env.prod*',
    mode: 'hard',
    enabled: true,
    builtIn: true,
    description: 'Production env files (.env.prod, .env.production*)'
  },
  {
    id: 'builtin-hard-dot-secrets',
    pattern: '**/.secrets*',
    mode: 'hard',
    enabled: true,
    builtIn: true,
    description: 'Hidden .secrets files'
  },
  {
    id: 'builtin-hard-secret-json',
    pattern: '**/*secret*.json',
    mode: 'hard',
    enabled: true,
    builtIn: true,
    description: 'Secret JSON files (without blocking source code)'
  },
  {
    id: 'builtin-hard-secret-yaml',
    pattern: '**/*secret*.y*ml',
    mode: 'hard',
    enabled: true,
    builtIn: true,
    description: 'Secret YAML files (without blocking source code)'
  },
  {
    id: 'builtin-hard-credentials-json',
    pattern: '**/*credential*.json',
    mode: 'hard',
    enabled: true,
    builtIn: true,
    description: 'Credential JSON files'
  },
  {
    id: 'builtin-hard-service-account',
    pattern: '**/service-account*.json',
    mode: 'hard',
    enabled: true,
    builtIn: true,
    description: 'Cloud service account credential JSON files'
  },
  {
    id: 'builtin-hard-firebase-admin',
    pattern: '**/firebase-adminsdk*.json',
    mode: 'hard',
    enabled: true,
    builtIn: true,
    description: 'Firebase Admin SDK key JSON files'
  },
  {
    id: 'builtin-hard-private-keys',
    pattern: '**/*.pem',
    mode: 'hard',
    enabled: true,
    builtIn: true,
    description: 'PEM private keys and certificates'
  },
  {
    id: 'builtin-hard-key-files',
    pattern: '**/*.key',
    mode: 'hard',
    enabled: true,
    builtIn: true,
    description: 'Private .key files'
  },
  {
    id: 'builtin-hard-keystores',
    pattern: '**/*.p12',
    mode: 'hard',
    enabled: true,
    builtIn: true,
    description: 'PKCS#12 certificate keystores'
  },
  {
    id: 'builtin-hard-pfx',
    pattern: '**/*.pfx',
    mode: 'hard',
    enabled: true,
    builtIn: true,
    description: 'PFX certificate bundles'
  },
  {
    id: 'builtin-hard-ssh-rsa',
    pattern: '**/id_rsa*',
    mode: 'hard',
    enabled: true,
    builtIn: true,
    description: 'SSH RSA private keys'
  },
  {
    id: 'builtin-hard-ssh-ed25519',
    pattern: '**/id_ed25519*',
    mode: 'hard',
    enabled: true,
    builtIn: true,
    description: 'SSH Ed25519 private keys'
  },
  {
    id: 'builtin-hard-npmrc',
    pattern: '**/.npmrc',
    mode: 'hard',
    enabled: true,
    builtIn: true,
    description: 'npm auth tokens (.npmrc)'
  },
  {
    id: 'builtin-hard-tfstate',
    pattern: '**/*.tfstate*',
    mode: 'hard',
    enabled: true,
    builtIn: true,
    description: 'Terraform/OpenTofu state files (contain plaintext secrets)'
  },
  {
    id: 'builtin-soft-dotenv',
    pattern: '**/.env',
    mode: 'soft-scrub',
    enabled: true,
    builtIn: true,
    description: 'Local .env (apps & tests still work; AI blocked + output scrubbed)'
  },
  {
    id: 'builtin-soft-dotenv-ext',
    pattern: '**/.env.*',
    mode: 'soft-scrub',
    enabled: true,
    builtIn: true,
    description: 'Local .env.* variants (apps & tests still work; AI blocked + output scrubbed)'
  },
  {
    id: 'builtin-soft-dotenv-dash',
    pattern: '**/.env-*',
    mode: 'soft-scrub',
    enabled: true,
    builtIn: true,
    description: 'Local .env-* variants (apps & tests still work; AI blocked + output scrubbed)'
  }
]
