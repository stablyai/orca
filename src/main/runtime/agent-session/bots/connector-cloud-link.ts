import { cloudTriggerPeopleSearch } from '../../../automations/bot-trigger-people'
import { botsCloudClient } from '../../../connector-cloud/bots-cloud-client'
import type { ConnectorCloud } from '../../../connector-cloud/connector-cloud'
import { CONNECTOR_CLOUD_TEAMS_TRIGGERS_FEATURE } from '#shared/connector-cloud-features'
import type { ConnectorCloudFeature } from '#shared/connectors/connector-cloud-contract'
import type { RuntimeCommands } from '../../construction/runtime-commands-contract'

/** This host's link to the Orca Cloud connector, which automations ask what they may use. */
export class ConnectorCloudLink {
  private cloud: ConnectorCloud | null = null

  constructor(
    private readonly automation: () => RuntimeCommands['automationController'],
    private readonly gitHubInstallations: RuntimeCommands['automationController']['gitHubInstallations']
  ) {}

  current(): ConnectorCloud | null {
    return this.cloud
  }

  connect(cloud: ConnectorCloud | null): void {
    this.cloud = cloud
    const automation = this.automation()
    const takes = (feature: ConnectorCloudFeature) => cloud?.cloudFeatures()?.has(feature) ?? false
    automation.takesThreadReplies = () => cloud?.takesThreadReplies() ?? false
    automation.placeRefs = () => cloud?.refResolver() ?? null
    automation.triggerPeople = (bot) =>
      cloud && takes('triggers.people')
        ? cloudTriggerPeopleSearch(botsCloudClient(cloud), bot)
        : null
    automation.gitHubInstallations = this.gitHubInstallations
    automation.cloudTriggers = () => ({
      own: takes('triggers.own'),
      github2: takes('triggers.github2'),
      workflows: takes('triggers.workflows'),
      ciFinished: takes('triggers.ci_finished'),
      releases: takes('triggers.releases'),
      except: takes('triggers.except'),
      project: takes('triggers.project'),
      teams: cloud?.cloudFeatures()?.has(CONNECTOR_CLOUD_TEAMS_TRIGGERS_FEATURE) ?? false
    })
  }
}
