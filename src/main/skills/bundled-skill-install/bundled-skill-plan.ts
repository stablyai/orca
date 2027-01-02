import { bundledSkillDigestOf } from './bundled-skill-plan-identity'
import { join } from 'node:path'
import type {
  BundledSkillOp,
  BundledSkillOpKind,
  BundledSkillPlan,
  BundledSkillPlanEntry
} from '#shared/skills/bundled/bundled-skill-plan'
import type { BundledSkillSource } from './bundled-skill-sources'
import {
  hasCloudReceipt,
  hasPendingCloudTransaction,
  stateKeysFor
} from './bundled-skill-cloud-state'
import {
  bundledSkillTextDigest,
  classifyBundledSkillPath,
  bundledSkillFreshnessClass,
  keptBesideAgentFiles,
  ORCA_COPY_CLASSES
} from './bundled-skill-classification'
import type { BundledSkillFilesystem } from './bundled-skill-filesystem'
import { recoverySiblings } from './bundled-skill-swap-recovery'
import { findBundledSkillSource } from './bundled-skill-source-selection'
import { formerLeavesBesideKeep, planFormerSkillPlacements } from './renamed-skill-placement'
import { planFormerRootPlacements } from './former-skill-roots'
import { otherBuildCopySource } from './bundled-skill-written-digests'
import {
  bundledSkillPathKey,
  linkPointsAt,
  resolveBundledSkillTargets,
  retirableBesideLink,
  type BundledSkillTargetRequest,
  type BundledSkillTargetRoot
} from './bundled-skill-targets'

export type BundledSkillPlanInput = BundledSkillTargetRequest & {
  /** Bundled skill names; every bundled skill when omitted. */
  names?: readonly string[]
  /** Target paths the user chose to Replace; `all` is `--force`, every replaceable one. */
  force?: readonly string[] | 'all'
  /** Update existing locations only; never spread the skill to another agent. Skip skills with no Orca copy. */
  installedOnly?: boolean
  /** `<userData>/skill-installs`, where cloud installs keep receipts and journals. */
  stateDirectory: string
  filesystem: BundledSkillFilesystem
  sources: readonly BundledSkillSource[]
}

type ResolvedBundledSkillPlan = {
  plan: BundledSkillPlan
  roots: BundledSkillTargetRoot[]
}

type SkillContext = {
  input: BundledSkillPlanInput
  source: BundledSkillSource
  digest: string
  force: Set<string> | 'all'
  roots: readonly BundledSkillTargetRoot[]
  sharedRoot?: BundledSkillTargetRoot
}

// `otherBuild`: the shared folder holds another Orca build's copy, so links to it are already right.
// `besideAgentFiles`: it was kept although an agent's files sit beside its SKILL.md.
type SharedTarget = {
  path: string
  realPath: string
  current: boolean
  otherBuild?: boolean
  besideAgentFiles?: boolean
}

const WRITES_SHARED_CURRENT = new Set<BundledSkillOpKind>(['keep', 'write', 'update', 'replace'])

type PlannedTarget = {
  op: BundledSkillOp
  /** An agent link into the shared slot, which it relies on. */
  linksShared: boolean
  holdsOrcaCopy: boolean
  formerInstalled: boolean
  leaves: BundledSkillOp[]
}

function cloneBundledSkillOp(
  op: BundledSkillOp,
  cleanup: BundledSkillOp['cleanup'],
  previous: BundledSkillOp['previous']
): BundledSkillOp {
  return {
    path: op.path,
    role: op.role,
    agents: op.agents,
    observed: op.observed,
    kind: op.kind,
    content: op.content,
    linkTarget: op.linkTarget,
    restoreFrom: op.restoreFrom,
    reason: op.reason,
    replaceable: op.replaceable,
    manualRestore: op.manualRestore,
    requires: op.requires,
    cleanup,
    previous
  }
}

/** Classifies one root's copy of the skill and decides its op, including another build's copy. */
async function planTarget(
  context: SkillContext,
  root: BundledSkillTargetRoot,
  shared: SharedTarget | null
): Promise<PlannedTarget> {
  const { filesystem, stateDirectory } = context.input
  const path = join(root.path, context.source.name)
  const stateKeys = stateKeysFor(path, join(root.realPath, context.source.name))
  const classified = await classifyBundledSkillPath(
    filesystem,
    path,
    context.source,
    context.digest,
    context.force === 'all' || context.force.has(bundledSkillPathKey(path))
  )
  const { observed } = classified
  const former = await planFormerSkillPlacements(
    context.input,
    root,
    context.source,
    context.digest,
    context.sharedRoot
  )
  const retiresFormer = former.previous.some((previous) => !previous.retain)
  const formerRoots = await planFormerRootPlacements(context, root)
  const linked = observed.kind === 'link' ? await filesystem.realpath(path) : null
  const link = observed.kind === 'link' ? { target: observed.target, linked } : null
  const linksShared =
    link && shared ? await linkPointsAt(filesystem, path, link, shared.realPath) : false
  // A link into the shared copy follows that copy's op, so its own class is never read.
  let folderClass = linksShared
    ? 'other'
    : await bundledSkillFreshnessClass(filesystem, classified, linked, context)
  let manualRestore = false
  // Cloud receipts identify a different package; a current replaced copy must settle as keep.
  if (
    (classified.folderClass === 'released' || classified.folderClass === 'edited') &&
    (await hasCloudReceipt(stateDirectory, stateKeys))
  ) {
    folderClass = 'other'
  } else if (folderClass === 'edited') {
    const source = await otherBuildCopySource(
      filesystem,
      context.input.destination,
      context.source,
      observed,
      path
    )
    if (source) {
      folderClass = 'other-build'
      // A person can restore one build's copy from the folder list. The global updater owns its own copies.
      manualRestore = source === 'orca'
    }
  }
  const { restoreFrom, cleanup } = await recoverySiblings(
    filesystem,
    context.source,
    context.digest,
    root,
    folderClass === 'absent'
  )
  const makeOp = (
    kind: BundledSkillOpKind,
    fields?: {
      content?: 'files' | 'link'
      linkTarget?: string
      restoreFrom?: BundledSkillOp['restoreFrom']
      reason?: BundledSkillOp['reason']
      replaceable?: boolean
      requires?: string
    }
  ): BundledSkillOp => ({
    path,
    role: root.role,
    agents: root.agents,
    observed,
    kind,
    content: fields?.content,
    linkTarget: fields?.linkTarget,
    restoreFrom: fields?.restoreFrom,
    reason: fields?.reason,
    replaceable: fields?.replaceable,
    manualRestore:
      manualRestore && (kind === 'replace' || fields?.reason === 'other-build') ? true : undefined,
    requires: fields?.requires,
    cleanup,
    previous: undefined
  })
  const leave = (reason: NonNullable<BundledSkillOp['reason']>, replaceable: boolean) =>
    makeOp('leave', { reason, replaceable })
  const files = (kind: 'write' | 'update' | 'copy' | 'replace'): BundledSkillOp =>
    makeOp(kind, { content: 'files' })
  // Do not link until the shared-copy operation succeeds.
  const linkToShared = (kind: 'link' | 'replace', target: SharedTarget): BundledSkillOp =>
    makeOp(kind, { content: 'link', linkTarget: target.path, requires: target.path })

  const decide = async (): Promise<BundledSkillOp> => {
    if (observed.kind === 'unreadable') {
      return leave('unreadable', false)
    }
    if (restoreFrom) {
      return makeOp('restore', { restoreFrom })
    }
    if (shared && linksShared) {
      // Retiring former placements into this link waits on the shared copy's own check.
      return shared.current || shared.otherBuild
        ? makeOp('keep', retiresFormer ? { requires: shared.path } : undefined)
        : leave('shared-not-current', false)
    }
    switch (folderClass) {
      case 'current':
        return makeOp('keep')
      case 'released':
        return files('update')
      case 'absent':
        if (!shared) {
          return files('write')
        }
        if (!shared.current && !(shared.otherBuild && filesystem.supportsLinks)) {
          return former.installed ? files('write') : leave('shared-not-current', false)
        }
        return filesystem.supportsLinks ? linkToShared('link', shared) : files('copy')
      case 'edited':
      case 'other-build':
      case 'other':
        break
    }
    if (context.force !== 'all' && !context.force.has(bundledSkillPathKey(path))) {
      // A different build's copy stays current until the person explicitly chooses this path.
      return folderClass === 'other-build'
        ? leave('other-build', false)
        : leave(folderClass === 'edited' ? 'edited' : 'other', true)
    }
    return shared?.current && filesystem.supportsLinks
      ? linkToShared('replace', shared)
      : files('replace')
  }

  const holdsOrcaCopy =
    former.installed || Boolean(restoreFrom) || ORCA_COPY_CLASSES.has(folderClass)
  const decision = await decide()
  // Only a folder holding just Orca's SKILL.md; a swap would move an agent's files to backups.
  const decided =
    decision.kind === 'keep' && classified.folderClass === 'current' && retiresFormer
      ? files('update')
      : decision
  const keepsFormer = decided.kind === 'keep' && former.previous.every((entry) => entry.retain)
  // Another manager's link: Orca never writes through it or retires what it resolves into.
  const external = decided.kind === 'keep' && linked !== null && !linksShared
  const retiring = [...(keepsFormer ? [] : former.previous), ...formerRoots]
  const previous = external ? await retirableBesideLink(filesystem, linked, retiring) : retiring
  const op =
    previous.length &&
    (WRITES_SHARED_CURRENT.has(decided.kind) || decided.kind === 'copy' || decided.kind === 'link')
      ? cloneBundledSkillOp(decided, decided.cleanup, previous)
      : decided
  const leaves =
    op.kind === 'keep'
      ? formerLeavesBesideKeep(former, keptBesideAgentFiles(op, shared?.besideAgentFiles))
      : former.leaves
  const writes = op.kind !== 'keep' && op.kind !== 'leave'
  if (!writes && op.cleanup.length === 0 && !op.previous?.length) {
    return { op, holdsOrcaCopy, linksShared, formerInstalled: former.installed, leaves }
  }
  const blocked = (await hasPendingCloudTransaction(stateDirectory, stateKeys))
    ? 'busy'
    : (await filesystem.canWrite(root.realPath))
      ? null
      : 'unwritable'
  if (!blocked) {
    return { op, holdsOrcaCopy, linksShared, formerInstalled: former.installed, leaves }
  }
  return {
    op: cloneBundledSkillOp(writes ? leave(blocked, false) : op, [], undefined),
    holdsOrcaCopy,
    linksShared,
    formerInstalled: former.installed,
    leaves
  }
}

/** Plans the shared root first, then agent roots, which may link to the shared copy. */
async function planSkill(
  input: BundledSkillPlanInput,
  roots: readonly BundledSkillTargetRoot[],
  source: BundledSkillSource
): Promise<BundledSkillPlanEntry | null> {
  const context: SkillContext = {
    input,
    source,
    digest: bundledSkillTextDigest(Buffer.from(source.text, 'utf8')),
    force: input.force === 'all' ? 'all' : new Set((input.force ?? []).map(bundledSkillPathKey)),
    roots,
    sharedRoot: roots.find((root) => root.role === 'shared')
  }
  const sharedRoot = roots.find((root) => root.role === 'shared')
  const sharedTarget = sharedRoot ? await planTarget(context, sharedRoot, null) : null
  const shared: SharedTarget | null =
    sharedRoot && sharedTarget
      ? {
          path: sharedTarget.op.path,
          realPath: join(sharedRoot.realPath, source.name),
          current: WRITES_SHARED_CURRENT.has(sharedTarget.op.kind),
          otherBuild: sharedTarget.op.reason === 'other-build',
          besideAgentFiles: keptBesideAgentFiles(sharedTarget.op)
        }
      : null
  const planAgents = async (target: SharedTarget | null) => {
    const agents: PlannedTarget[] = []
    for (const root of roots.filter((entry) => entry.role === 'agent')) {
      agents.push(await planTarget(context, root, target))
    }
    return agents
  }
  let agents = await planAgents(shared)
  const targets = [...(sharedTarget ? [sharedTarget] : []), ...agents]
  if (!input.installedOnly) {
    return {
      name: source.name,
      digest: context.digest,
      ops: targets.flatMap((target) => [target.op, ...target.leaves])
    }
  }
  if (!targets.some((target) => target.holdsOrcaCopy)) {
    return null
  }
  // Only repair an existing agent link into an empty shared slot; other updates must not create a new shared copy.
  const keepShared =
    sharedTarget &&
    (sharedTarget.formerInstalled ||
      isPresent(sharedTarget.op) ||
      agents.some((target) => target.op.kind === 'keep' && target.linksShared))
  if (!keepShared && shared?.current) {
    agents = await planAgents({ ...shared, current: false })
  }
  const ops = [
    ...(keepShared ? [sharedTarget.op, ...sharedTarget.leaves] : []),
    ...agents.flatMap((target) =>
      target.formerInstalled || isPresent(target.op) ? [target.op, ...target.leaves] : []
    )
  ]
  return { name: source.name, digest: context.digest, ops }
}

/** Interrupted siblings count as presence even when the target is absent. */
function isPresent(op: BundledSkillOp): boolean {
  return op.observed.kind !== 'absent' || op.restoreFrom !== undefined || op.cleanup.length > 0
}

/** Preview and execute share planning; execution requires the same digest before applying it. */
export async function buildBundledSkillPlan(
  input: BundledSkillPlanInput
): Promise<ResolvedBundledSkillPlan> {
  const roots = await resolveBundledSkillTargets(input, input.filesystem)
  const selected = input.names
    ? [...new Set(input.names.map((name) => findBundledSkillSource(input.sources, name)))]
    : input.sources
  const skills: BundledSkillPlanEntry[] = []
  for (const source of selected) {
    const entry = await planSkill(input, roots, source)
    if (entry) {
      skills.push(entry)
    }
  }
  return {
    plan: {
      scope: input.destination.scope,
      homeDirectory: input.destination.homeDirectory,
      skills,
      planDigest: bundledSkillDigestOf(skills)
    },
    roots
  }
}
