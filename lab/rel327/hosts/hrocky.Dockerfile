FROM rockylinux:8
RUN dnf -y -q install openssh-server openssh-clients git procps-ng python3 iproute tar gzip util-linux findutils >/dev/null && mkdir -p /run/sshd && useradd -m -s /bin/bash -u 1000 tester && chmod 700 /home/tester && rm -f /run/nologin /etc/nologin
COPY entry.sh /entry.sh
CMD ["/bin/sh", "/entry.sh"]
