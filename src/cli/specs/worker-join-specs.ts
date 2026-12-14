import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const WORKER_JOIN_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['join'],
    summary: 'Make the Orca running here a worker of a coordinator, with a join link it minted',
    usage: 'orca join [-] [--link-file <path>] [--json]   (or pipe the link on stdin)',
    allowedFlags: [...GLOBAL_FLAGS, 'link-file', 'source'],
    // Only `-` (stdin, the default): a link given here would show in `ps`.
    positionalArgs: ['source'],
    notes: [
      'The coordinator owner makes the link in the Orca app or on a paired phone (Fleet → Generate worker join link). Host links work once and expire; pool links are for the Kubernetes chart.',
      'The link is read from stdin or a file, never from the command line, where other users could read it.',
      'This Orca then dials the coordinator and keeps that one connection open; it pairs with nothing else and takes work only from it. Needs the worker fleet on here (`orca orchestration fleet on`).',
      'Run `orca leave` to stop being a worker. A coordinator that removes this worker ends it the same way.'
    ],
    examples: ['pbpaste | orca join', 'orca join --link-file ./join-link', 'orca join -']
  },
  {
    path: ['leave'],
    summary: 'Stop being a worker of a coordinator',
    usage: 'orca leave [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Closes the connection to the coordinator and forgets it. The coordinator sees this host fall silent: work still running here is not resumed elsewhere until a person runs server-lost for it there.'
    ]
  },
  {
    path: ['orchestration', 'join-links'],
    summary: 'List the worker join links this coordinator minted',
    usage: 'orca orchestration join-links [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Links are minted and revoked by a person in the Orca app or on a paired phone; the secret is never listed.'
    ]
  },
  {
    path: ['orchestration', 'joined-workers'],
    summary: 'List the machines that joined this coordinator as workers',
    usage: 'orca orchestration joined-workers [--json]',
    allowedFlags: [...GLOBAL_FLAGS]
  },
  {
    path: ['orchestration', 'worker-image'],
    summary: 'Show the worker image and chart joinable pools use',
    usage: 'orca orchestration worker-image [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'The image set here, else the one this Orca release was built with. Create joinable pool prefills it; a pool keeps the image it was made with until you change it.'
    ]
  },
  {
    path: ['orchestration', 'worker-image-set'],
    summary: 'Set the worker image new joinable pools start with',
    usage:
      'orca orchestration worker-image-set (--image <repository@sha256:digest> [--orca-version <version>] | --clear) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'image', 'orca-version', 'clear'],
    booleanFlags: ['clear'],
    notes: [
      'The image is pinned by digest, never a tag. --orca-version is the Orca version inside it; the app warns when it differs from this coordinator’s.',
      'Yours to run outside an agent session. Existing pools keep their image; "Use current worker image" on a pool switches it.'
    ],
    examples: [
      'orca orchestration worker-image-set --image ghcr.io/example/orca-worker@sha256:<digest> --orca-version 1.4.2'
    ]
  },
  {
    path: ['orchestration', 'worker-chart-set'],
    summary: 'Set the Helm chart joinable pools install from',
    usage:
      'orca orchestration worker-chart-set (--chart <oci://registry/path/orca-worker-pool> --chart-version <version> | --clear) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'chart', 'chart-version', 'clear'],
    booleanFlags: ['clear'],
    notes: [
      'A pool’s "Copy install command" installs this chart at this version with one helm command. Unset, a release build uses the chart its delivery published (the ref and tag it was built with), not its own app version.',
      'Yours to run outside an agent session.'
    ],
    examples: [
      'orca orchestration worker-chart-set --chart oci://ghcr.io/example/charts/orca-worker-pool --chart-version 1.4.2'
    ]
  }
]
