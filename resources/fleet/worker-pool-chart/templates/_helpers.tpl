{{/* values.yaml's defaults, filled into keys .Values lacks: helm upgrade --reuse-values keeps a release's values from an
older chart without the keys added since. Keep in step with values.yaml (check-worker-pool-chart.sh compares them). */}}
{{- define "orca-worker-pool.defaultValues" -}}
coordinator:
  address: ""
  port: 6768
  publicKey: ""
pool:
  name: ""
mode: fixed
agentsPerPod: ""
replicas: 1
manager:
  admissionPolicy:
    enabled: false
  resources:
    requests:
      cpu: 500m
      memory: 2Gi
    limits:
      memory: 2Gi
image:
  repository: ghcr.io/stablyai/orca-worker
  digest: ""
  tag: ""
  pullPolicy: IfNotPresent
imagePullSecrets: []
join:
  link: ""
  existingSecret: ""
  key: link
  managerLink: ""
  managerKey: manager-link
serve:
  port: 6768
  command: orca-ide
  init: [/usr/bin/tini, --]
  homePath: /var/lib/orca
  projectRoot: workspaces
resources:
  requests:
    cpu: "1"
    memory: 2Gi
  limits:
    memory: 2Gi
persistence:
  enabled: true
  storageClass: ""
  size: 40Gi
  onRetire: reuse
priorityClassName: ""
terminationGracePeriodSeconds: 60
nodeSelector: {}
tolerations: []
affinity: {}
podLabels: {}
podAnnotations: {}
namespace:
  create: false
serviceAccount:
  create: true
  name: ""
podDisruptionBudget:
  enabled: true
  maxUnavailable: 1
resumeWorkOnRestart: true
networkPolicy:
  enabled: true
  coordinatorCIDR: ""
  dns:
    namespace: kube-system
    podLabels:
      k8s-app: kube-dns
  allowPublicEgress: true
  extraEgressCIDRs: []
  credentialGateway:
    cidr: ""
    port: 0
  apiServerCIDR: ""
  apiServerPort: 443
extraEnv: []
extraVolumes: []
extraVolumeMounts: []
{{- end -}}

{{/* Sets each key of <defaults> that <values> lacks (or holds null), recursing into maps. Args: list values defaults. */}}
{{- define "orca-worker-pool.fillDefaults" -}}
{{- $values := index . 0 -}}
{{- range $key, $default := index . 1 -}}
{{- $value := index $values $key -}}
{{- if kindIs "invalid" $value -}}
{{- $_ := set $values $key $default -}}
{{- else if and (kindIs "map" $value) (kindIs "map" $default) -}}
{{- include "orca-worker-pool.fillDefaults" (list $value $default) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/* Every template includes this first, so a value an older release lacks renders as values.yaml's default. */}}
{{- define "orca-worker-pool.applyDefaults" -}}
{{- include "orca-worker-pool.fillDefaults" (list .Values (include "orca-worker-pool.defaultValues" . | fromYaml)) -}}
{{- end -}}

{{- define "orca-worker-pool.name" -}}orca-worker{{- end -}}

{{- define "orca-worker-pool.fullname" -}}
{{- if contains .Values.pool.name .Release.Name -}}
{{- .Release.Name | trunc 52 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name (required "pool.name is required" .Values.pool.name) | trunc 52 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{- define "orca-worker-pool.selectorLabels" -}}
app.kubernetes.io/name: {{ include "orca-worker-pool.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "orca-worker-pool.labels" -}}
{{ include "orca-worker-pool.selectorLabels" . }}
app.kubernetes.io/part-of: {{ required "pool.name is required" .Values.pool.name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
{{- end -}}

{{- define "orca-worker-pool.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
{{- default (include "orca-worker-pool.fullname" .) .Values.serviceAccount.name -}}
{{- else -}}
{{- default "default" .Values.serviceAccount.name -}}
{{- end -}}
{{- end -}}

{{- define "orca-worker-pool.joinSecret" -}}
{{- default (printf "%s-join" .Values.pool.name) .Values.join.existingSecret -}}
{{- end -}}

{{- define "orca-worker-pool.image" -}}
{{- $repo := required "image.repository is required" .Values.image.repository -}}
{{- if .Values.image.digest -}}
{{- if not (regexMatch "^sha256:[0-9a-f]{64}$" .Values.image.digest) -}}
{{- fail "image.digest must be sha256:<64 hex>" -}}
{{- end -}}
{{- printf "%s@%s" $repo .Values.image.digest -}}
{{- else -}}
{{- printf "%s:%s" $repo (.Values.image.tag | default .Chart.AppVersion | toString) -}}
{{- end -}}
{{- end -}}

{{- define "orca-worker-pool.coordinatorCIDR" -}}
{{- if .Values.networkPolicy.coordinatorCIDR -}}
{{- .Values.networkPolicy.coordinatorCIDR -}}
{{- else if regexMatch "^[0-9]{1,3}(\\.[0-9]{1,3}){3}$" .Values.coordinator.address -}}
{{- printf "%s/32" .Values.coordinator.address -}}
{{- else if contains ":" .Values.coordinator.address -}}
{{- printf "%s/128" .Values.coordinator.address -}}
{{- else -}}
{{- fail "networkPolicy.coordinatorCIDR is required when coordinator.address is not an IP address" -}}
{{- end -}}
{{- end -}}

{{/* Egress of every pool pod under the NetworkPolicy: coordinator, DNS, public internet, gateway, extras. */}}
{{- define "orca-worker-pool.egressRules" -}}
- to:
    - ipBlock:
        cidr: {{ include "orca-worker-pool.coordinatorCIDR" . }}
  ports:
    - protocol: TCP
      port: {{ .Values.coordinator.port }}
- to:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: {{ .Values.networkPolicy.dns.namespace }}
      podSelector:
        matchLabels:
          {{- toYaml .Values.networkPolicy.dns.podLabels | nindent 10 }}
  ports:
    - protocol: UDP
      port: 53
    - protocol: TCP
      port: 53
{{- if .Values.networkPolicy.allowPublicEgress }}
# Private, carrier-grade NAT and link-local (cloud metadata) ranges stay closed.
- to:
    - ipBlock:
        cidr: 0.0.0.0/0
        except:
          - 10.0.0.0/8
          - 172.16.0.0/12
          - 192.168.0.0/16
          - 100.64.0.0/10
          - 169.254.0.0/16
{{- end }}
{{- with .Values.networkPolicy.credentialGateway }}
{{- if .cidr }}
- to:
    - ipBlock:
        cidr: {{ .cidr }}
  ports:
    - protocol: TCP
      port: {{ required "networkPolicy.credentialGateway.port is required with its cidr" (.port | int | default nil) }}
{{- end }}
{{- end }}
{{- range .Values.networkPolicy.extraEgressCIDRs }}
- to:
    - ipBlock:
        cidr: {{ . }}
{{- end }}
{{- end -}}

{{- define "orca-worker-pool.probe" -}}
- node
- -e
- {{ printf "const s = require(\"node:net\").connect(%v, \"127.0.0.1\"); s.on(\"connect\", () => s.end()); s.on(\"error\", () => process.exit(1));" .Values.serve.port | quote }}
{{- end -}}

{{/* Init container: this pod's own machine id, mounted over /etc/machine-id (the image's copy is the
same in every pod). Kept in the home so a restart keeps it: Orca binds its sealed credentials to it. */}}
{{- define "orca-worker-pool.machineIdInit" -}}
- name: machine-id
  image: {{ include "orca-worker-pool.image" . }}
  imagePullPolicy: {{ .Values.image.pullPolicy }}
  command:
    - /bin/sh
    - -c
    - |
      set -eu
      home=$1
      saved="$home/.orca-machine-id"
      valid() { printf '%s' "$1" | grep -Eq '^[0-9a-f]{32}$' && [ "$1" != 00000000000000000000000000000000 ]; }
      id=$(cat "$saved" 2>/dev/null || true)
      # A home whose credentials were sealed under the image's id before this init existed keeps that id.
      if ! valid "$id" && [ -n "$(find "$home" -maxdepth 4 -name 'orcad-secret-store-*.json' 2>/dev/null | head -n 1)" ]; then
        id=$(cat /etc/machine-id 2>/dev/null || true)
      fi
      valid "$id" || id=$(tr -d '-' </proc/sys/kernel/random/uuid)
      printf '%s\n' "$id" >"$saved"
      printf '%s\n' "$id" >/run/orca-machine/machine-id
    - machine-id
    - {{ .Values.serve.homePath | quote }}
  securityContext:
    allowPrivilegeEscalation: false
    readOnlyRootFilesystem: true
    capabilities:
      drop:
        - ALL
  resources:
    requests:
      cpu: 10m
      memory: 16Mi
    limits:
      memory: 64Mi
  volumeMounts:
    - name: home
      mountPath: {{ .Values.serve.homePath }}
    - name: machine-id
      mountPath: /run/orca-machine
{{- end -}}

{{/* The worker pod spec without its home volume: the StatefulSet adds one, the manager a volume per pod. */}}
{{- define "orca-worker-pool.workerPodSpec" -}}
automountServiceAccountToken: false
serviceAccountName: {{ include "orca-worker-pool.serviceAccountName" . }}
{{- with .Values.priorityClassName }}
priorityClassName: {{ . }}
{{- end }}
terminationGracePeriodSeconds: {{ .Values.terminationGracePeriodSeconds }}
{{- with .Values.imagePullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
securityContext:
  runAsNonRoot: true
  runAsUser: 1000
  runAsGroup: 1000
  fsGroup: 1000
  fsGroupChangePolicy: OnRootMismatch
  seccompProfile:
    type: RuntimeDefault
initContainers:
  {{- include "orca-worker-pool.machineIdInit" . | nindent 2 }}
containers:
  - name: orca
    image: {{ include "orca-worker-pool.image" . }}
    imagePullPolicy: {{ .Values.image.pullPolicy }}
    command:
      {{- range .Values.serve.init }}
      - {{ . | quote }}
      {{- end }}
      - /bin/sh
      - -c
    # One serve per volume (flock); it dials out to the coordinator with the mounted join link.
    args:
      - |
        set -eu
        mkdir -p "{{ .Values.serve.homePath }}/{{ .Values.serve.projectRoot }}"
        exec flock --no-fork --nonblock "{{ .Values.serve.homePath }}/.orca-serve.lock" \
          {{ .Values.serve.command }} serve --bind 127.0.0.1 --port {{ .Values.serve.port }} --no-pairing \
          --join-file /etc/orca-join/{{ .Values.join.key }} \
          --project-root "{{ .Values.serve.homePath }}/{{ .Values.serve.projectRoot }}"
    env:
      - name: ORCA_ELECTRON_NO_SANDBOX
        value: "1"
      - name: ORCA_WORKER_FLEET
        value: "1"
      {{- if .Values.resumeWorkOnRestart }}
      - name: ORCA_RESUME_WORK_ON_RESTART
        value: "1"
      {{- end }}
      - name: ORCA_INSTANCE_ID
        valueFrom:
          fieldRef:
            fieldPath: metadata.name
      {{- with .Values.extraEnv }}
      {{- toYaml . | nindent 6 }}
      {{- end }}
    securityContext:
      allowPrivilegeEscalation: false
      capabilities:
        drop:
          - ALL
    resources:
      {{- toYaml .Values.resources | nindent 6 }}
    # serve listens on loopback only, so probes run inside the pod.
    startupProbe:
      exec:
        command:
          {{- include "orca-worker-pool.probe" . | nindent 10 }}
      timeoutSeconds: 2
      periodSeconds: 5
      failureThreshold: 60
    readinessProbe:
      exec:
        command:
          {{- include "orca-worker-pool.probe" . | nindent 10 }}
      timeoutSeconds: 2
      periodSeconds: 5
    volumeMounts:
      - name: home
        mountPath: {{ .Values.serve.homePath }}
      - name: join
        mountPath: /etc/orca-join
        readOnly: true
      - name: machine-id
        mountPath: /etc/machine-id
        subPath: machine-id
        readOnly: true
      {{- with .Values.extraVolumeMounts }}
      {{- toYaml . | nindent 6 }}
      {{- end }}
{{- with .Values.nodeSelector }}
nodeSelector:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.tolerations }}
tolerations:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.affinity }}
affinity:
  {{- toYaml . | nindent 2 }}
{{- end }}
volumes:
  - name: join
    secret:
      secretName: {{ include "orca-worker-pool.joinSecret" . }}
      # 0400 in decimal: the manager reads this template as YAML 1.2, where 0400 is four hundred.
      defaultMode: 256
      items:
        - key: {{ .Values.join.key }}
          path: {{ .Values.join.key }}
  - name: machine-id
    emptyDir:
      medium: Memory
      sizeLimit: 1Mi
  {{- with .Values.extraVolumes }}
  {{- toYaml . | nindent 2 }}
  {{- end }}
{{- end -}}

{{/* A CPU quantity in cores: "100m" -> 0.1, "2" -> 2. */}}
{{- define "orca-worker-pool.cpuCores" -}}
{{- $q := toString . -}}
{{- if hasSuffix "m" $q -}}{{- divf (trimSuffix "m" $q | atoi) 1000 -}}{{- else -}}{{- $q -}}{{- end -}}
{{- end -}}

{{/* A memory quantity in MiB: "512Mi" -> 512, "2Gi" -> 2048. */}}
{{- define "orca-worker-pool.memoryMib" -}}
{{- $q := toString . -}}
{{- if hasSuffix "Gi" $q -}}{{- mul (trimSuffix "Gi" $q | atoi) 1024 -}}{{- else -}}{{- trimSuffix "Mi" $q | atoi -}}{{- end -}}
{{- end -}}

{{/* CEL that holds when <path> has every field of <value> (a rendered template part) with equal values and
lists of equal length; Kubernetes defaults may fill fields the template leaves out. Args: list path value. */}}
{{- define "orca-worker-pool.celMatch" -}}
{{- $path := index . 0 -}}
{{- $value := index . 1 -}}
{{- if kindIs "map" $value -}}
{{- $terms := list -}}
{{- range $key := keys $value | sortAlpha -}}
{{- $field := printf "%s.%s" $path $key -}}
{{- $item := index $value $key -}}
{{- if kindIs "invalid" $item -}}
{{- $terms = append $terms (printf "!has(%s)" $field) -}}
{{- else -}}
{{- $terms = append $terms (printf "has(%s) && %s" $field (include "orca-worker-pool.celMatch" (list $field $item))) -}}
{{- end -}}
{{- end -}}
{{- if $terms }}({{ join " && " $terms }}){{ else }}true{{ end -}}
{{- else if kindIs "slice" $value -}}
{{- $terms := list (printf "size(%s) == %d" $path (len $value)) -}}
{{- range $i, $item := $value -}}
{{- $terms = append $terms (include "orca-worker-pool.celMatch" (list (printf "%s[%d]" $path $i) $item)) -}}
{{- end -}}
({{ join " && " $terms }})
{{- else if kindIs "string" $value -}}
{{ $path }} == '{{ $value | replace "\\" "\\\\" | replace "'" "\\'" | replace "\n" "\\n" }}'
{{- else if kindIs "bool" $value -}}
{{ $path }} == {{ $value }}
{{- else -}}
{{ $path }} == {{ int64 $value }}
{{- end -}}
{{- end -}}
