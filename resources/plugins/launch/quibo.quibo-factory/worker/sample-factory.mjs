// Invented rows for the Workflows, Members, Budgets and Machines panels in sample mode.
const ORGANISATION = 'sample.example'

export const SAMPLE_REFUSAL = 'Sample data is read only. Turn it off to make changes.'

const machine = (id, name, status, reason, runAgents, agentCount) => ({
  id,
  name,
  status,
  reason,
  runAgents,
  agentCount,
  self: false
})

export const SAMPLE_MACHINES = {
  configured: true,
  person: true,
  machines: [
    machine('sample-laptop', 'Sample laptop', 'not-claiming', 'Run agents is off', false, 0),
    machine('sample-build', 'Sample build box', 'online', null, true, 2),
    machine('sample-cloud', 'Sample cloud runner', 'offline', 'No recent heartbeat', true, 0)
  ],
  error: null,
  sample: true
}

const step = (name, needsApproval = false) => ({ name, needsApproval })

export const SAMPLE_WORKFLOWS = {
  organisation: ORGANISATION,
  workflows: [
    {
      name: 'Feature delivery',
      steps: [step('Plan', true), step('Build'), step('Review', true)],
      runner: { kind: 'any' },
      requiredSecrets: []
    },
    {
      name: 'Nightly release check',
      steps: [step('Build release'), step('Publish notes', true)],
      runner: { kind: 'machine', machineId: 'sample-build' },
      requiredSecrets: ['SAMPLE_RELEASE_TOKEN']
    },
    {
      name: 'Legacy triage',
      steps: [step('Label tickets')],
      runner: { kind: 'local-only' },
      requiredSecrets: [],
      disabled: true
    }
  ],
  machines: SAMPLE_MACHINES.machines.map(({ id, name }) => ({ id, name })),
  error: null,
  sample: true
}

export const SAMPLE_MEMBERS = {
  organisation: ORGANISATION,
  members: [
    { id: 'sample-owner', name: 'Alex Example', role: 'owner' },
    { id: 'sample-admin', name: 'Sam Placeholder', role: 'admin' },
    { id: 'sample-member', name: 'Robin Demo', role: 'member' },
    { id: 'sample-runner', name: 'Sample cloud runner', role: 'cloud-runner' }
  ],
  error: null,
  sample: true
}

export const SAMPLE_BUDGETS = {
  organisation: ORGANISATION,
  budgets: [
    {
      scope: { kind: 'global', id: null },
      name: 'Whole organisation',
      tiers: [50, 80],
      limit: 100,
      spent: 42
    },
    {
      scope: { kind: 'project', id: 'sample-shop' },
      name: 'Project sample-shop',
      tiers: [20],
      limit: 30,
      spent: 24
    }
  ],
  targets: [{ kind: 'machine', id: 'sample-build', name: 'Machine Sample build box' }],
  doctor: { maxConcurrent: 1, maxPerWindow: 5, windowMinutes: 60 },
  error: null,
  sample: true
}
