// Leader routing without touching pods: the Service has no selector, and the leader writes the one named
// EndpointSlice behind it (RBAC by resourceName). Standbys stay ready for rollouts and PDBs; only the slice says
// who serves. A partitioned ex-leader can't write; the next leader overwrites the slice at takeover.
export class LeaderEndpoint {
  constructor({ api, namespace, name, service, podName, podIp, nodeName, ports }) {
    this.api = api
    this.path = `/apis/discovery.k8s.io/v1/namespaces/${namespace}/endpointslices/${name}`
    this.service = service
    this.podName = podName
    this.podIp = podIp
    this.nodeName = nodeName
    this.ports = ports
    this.namespace = namespace
  }

  /**
   * Reconciles the slice: points the Service at this pod (ready) or withdraws this pod's address. Reads every time,
   * so a slice reset by anything else is re-asserted on the next tick; the PUT carries the read's resourceVersion,
   * so a newer leader's write makes a stale withdraw fail instead of clearing it.
   */
  async publish(ready) {
    const current = await this.api('GET', this.path)
    const addresses = (current.endpoints ?? []).flatMap((endpoint) => endpoint.addresses ?? [])
    const pointsHere = addresses.includes(this.podIp)
    if (!ready && !pointsHere) {
      return
    }
    if (ready && pointsHere && addresses.length === 1 && current.endpoints[0].conditions?.ready === true) {
      return
    }
    const endpoints = ready
      ? [
          {
            addresses: [this.podIp],
            conditions: { ready: true, serving: true, terminating: false },
            nodeName: this.nodeName,
            targetRef: { kind: 'Pod', name: this.podName, namespace: this.namespace }
          }
        ]
      : []
    await this.api('PUT', this.path, {
      ...current,
      metadata: { ...current.metadata, labels: { ...current.metadata.labels, 'kubernetes.io/service-name': this.service } },
      addressType: 'IPv4',
      ports: this.ports,
      endpoints
    })
  }
}
